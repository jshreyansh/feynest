"""Before a TestFlight build: make sure the bundle ID is registered and the
app exists in App Store Connect, so a missing app fails in seconds with a
clear message instead of after a ten-minute build.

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


def call(method: str, path: str, body: dict | None = None) -> dict:
    req = urllib.request.Request(API + path, method=method, data=json.dumps(body).encode() if body else None)
    req.add_header("Authorization", f"Bearer {token()}")
    req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=30) as res:
            return json.load(res)
    except urllib.error.HTTPError as err:
        detail = err.read().decode(errors="replace")[:500]
        print(f"::error::App Store Connect said {err.code} for {method} {path}: {detail}")
        sys.exit(1)


def main() -> None:
    bundle = os.environ["BUNDLE_ID"]
    q = urllib.parse.quote(bundle)
    ids = call("GET", f"/bundleIds?filter[identifier]={q}&limit=5")["data"]
    if not any(i["attributes"]["identifier"] == bundle for i in ids):
        call("POST", "/bundleIds", {"data": {"type": "bundleIds", "attributes": {"identifier": bundle, "name": "Feynest", "platform": "IOS"}}})
        print(f"Registered the bundle ID {bundle}.")
    apps = call("GET", f"/apps?filter[bundleId]={q}&limit=5")["data"]
    if not apps:
        print(
            f"::error::No app in App Store Connect uses {bundle} yet. In App Store Connect, open Apps, "
            f"click + then New App, pick iOS, name it, choose the bundle ID {bundle}, then run this again."
        )
        sys.exit(1)
    print(f"App Store Connect app found: {apps[0]['attributes'].get('name')} ({apps[0]['id']}).")


if __name__ == "__main__":
    main()
