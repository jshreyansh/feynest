"""Before a TestFlight build: make sure the bundle ID is registered with
Push Notifications on, the app exists in App Store Connect, and there is an
internal tester group with the account holder in it. A missing app fails in
seconds with a clear message instead of after a ten-minute build.

Reads ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_PATH and BUNDLE_ID from the env.
"""

import json
import os
import sys
import time
import urllib.parse
import urllib.request

import jwt  # PyJWT, with cryptography for ES256

API = "https://api.appstoreconnect.apple.com/v1"


def token() -> str:
    with open(os.environ["ASC_KEY_PATH"], encoding="utf-8") as f:
        key = f.read()
    now = int(time.time())
    return jwt.encode(
        {"iss": os.environ["ASC_ISSUER_ID"], "iat": now, "exp": now + 900, "aud": "appstoreconnect-v1"},
        key,
        algorithm="ES256",
        headers={"kid": os.environ["ASC_KEY_ID"], "typ": "JWT"},
    )


def call(method: str, path: str, body: dict | None = None, ok: tuple[int, ...] = ()) -> dict:
    req = urllib.request.Request(API + path, method=method, data=json.dumps(body).encode() if body else None)
    req.add_header("Authorization", f"Bearer {token()}")
    req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=30) as res:
            return json.load(res)
    except urllib.error.HTTPError as err:
        detail = err.read().decode(errors="replace")[:500]
        if err.code in ok:
            print(f"App Store Connect said {err.code} for {method} {path}, which is fine here.")
            return {"data": []}
        print(f"::error::App Store Connect said {err.code} for {method} {path}: {detail}")
        sys.exit(1)


def ensure_push(bundle_id: str) -> None:
    """Push Notifications, and Time Sensitive so approvals get through Focus."""
    caps = call("GET", f"/bundleIds/{bundle_id}/bundleIdCapabilities")["data"]
    have = {c["attributes"].get("capabilityType") for c in caps}
    for cap in ("PUSH_NOTIFICATIONS", "USERNOTIFICATIONS_TIMESENSITIVE"):
        if cap in have:
            continue
        call(
            "POST",
            "/bundleIdCapabilities",
            {
                "data": {
                    "type": "bundleIdCapabilities",
                    "attributes": {"capabilityType": cap},
                    "relationships": {"bundleId": {"data": {"type": "bundleIds", "id": bundle_id}}},
                }
            },
            ok=(409,),
        )
        print(f"Turned on {cap} for the bundle ID.")


def ensure_testers(app_id: str) -> None:
    """An internal group that gets every build, with the account holder in it."""
    groups = call("GET", f"/apps/{app_id}/betaGroups?limit=50")["data"]
    group = next((g for g in groups if g["attributes"].get("isInternalGroup")), None)
    if group is None:
        group = call(
            "POST",
            "/betaGroups",
            {
                "data": {
                    "type": "betaGroups",
                    "attributes": {"name": "Feynest team", "isInternalGroup": True, "hasAccessToAllBuilds": True},
                    "relationships": {"app": {"data": {"type": "apps", "id": app_id}}},
                }
            },
        )["data"]
        print("Made the internal TestFlight group Feynest team.")
    in_group = {t["attributes"].get("email", "").lower() for t in call("GET", f"/betaGroups/{group['id']}/betaTesters?limit=200")["data"]}
    print(f"Internal TestFlight group {group['attributes'].get('name')!r}: {len(in_group)} tester(s), every build: {group['attributes'].get('hasAccessToAllBuilds')}.")
    users = call("GET", "/users?limit=200")["data"]
    holders = [u for u in users if "ACCOUNT_HOLDER" in (u["attributes"].get("roles") or [])]
    print(f"Account holder already in the group: {any((u['attributes'].get('username') or '').lower() in in_group for u in holders)}.")
    for user in users:
        a = user["attributes"]
        if "ACCOUNT_HOLDER" not in (a.get("roles") or []):
            continue
        email = (a.get("username") or "").lower()
        if not email or email in in_group:
            continue
        call(
            "POST",
            "/betaTesters",
            {
                "data": {
                    "type": "betaTesters",
                    "attributes": {"email": email, "firstName": a.get("firstName") or "", "lastName": a.get("lastName") or ""},
                    "relationships": {"betaGroups": {"data": [{"type": "betaGroups", "id": group["id"]}]}},
                }
            },
            ok=(409,),
        )
        print("Added the account holder to the internal TestFlight group.")


def main() -> None:
    bundle = os.environ["BUNDLE_ID"]
    q = urllib.parse.quote(bundle)
    ids = [i for i in call("GET", f"/bundleIds?filter[identifier]={q}&limit=5")["data"] if i["attributes"]["identifier"] == bundle]
    if ids:
        bundle_id = ids[0]["id"]
    else:
        bundle_id = call("POST", "/bundleIds", {"data": {"type": "bundleIds", "attributes": {"identifier": bundle, "name": "Feynest", "platform": "IOS"}}})["data"]["id"]
        print(f"Registered the bundle ID {bundle}.")
    try:
        ensure_push(bundle_id)
    except SystemExit:
        print("::warning::Couldn't turn on Push Notifications for the bundle ID; Xcode will try while signing.")
    apps = call("GET", f"/apps?filter[bundleId]={q}&limit=5")["data"]
    if not apps:
        print(
            f"::error::No app in App Store Connect uses {bundle} yet. In App Store Connect, open Apps, "
            f"click + then New App, pick iOS, name it, choose the bundle ID {bundle}, then run this again."
        )
        sys.exit(1)
    print(f"App Store Connect app found: {apps[0]['attributes'].get('name')} ({apps[0]['id']}).")
    try:
        ensure_testers(apps[0]["id"])
    except SystemExit:
        print("::warning::Couldn't set up the internal TestFlight group; add yourself in App Store Connect > TestFlight.")


if __name__ == "__main__":
    main()
