"""Read-only: where the latest TestFlight builds stand (processing, export
compliance, internal testing) and who is in the internal group."""

import os
import urllib.parse

from asc_check import call

bundle = os.environ["BUNDLE_ID"]
app = call("GET", f"/apps?filter[bundleId]={urllib.parse.quote(bundle)}&limit=1")["data"][0]
print(f"App {app['attributes'].get('name')} ({app['id']})")
builds = call("GET", f"/builds?filter[app]={app['id']}&sort=-uploadedDate&limit=5&include=buildBetaDetail")
details = {d["id"]: d["attributes"] for d in builds.get("included", []) if d["type"] == "buildBetaDetails"}
for b in builds["data"]:
    a = b["attributes"]
    rel = (b.get("relationships", {}).get("buildBetaDetail", {}).get("data") or {}).get("id")
    d = details.get(rel, {})
    print(
        f"Build {a.get('version')}: processing={a.get('processingState')} expired={a.get('expired')} "
        f"usesNonExemptEncryption={a.get('usesNonExemptEncryption')} "
        f"internal={d.get('internalBuildState')} external={d.get('externalBuildState')} uploaded={a.get('uploadedDate')}"
    )
for g in call("GET", f"/apps/{app['id']}/betaGroups?limit=20")["data"]:
    ga = g["attributes"]
    testers = call("GET", f"/betaGroups/{g['id']}/betaTesters?limit=50")["data"]
    states = [t["attributes"].get("state") for t in testers]
    gb = call("GET", f"/betaGroups/{g['id']}/builds?limit=10")["data"]
    print(
        f"Group {ga.get('name')!r}: internal={ga.get('isInternalGroup')} allBuilds={ga.get('hasAccessToAllBuilds')} "
        f"testers={len(testers)} tester_states={states} builds={[x['attributes'].get('version') for x in gb]}"
    )
