#!/usr/bin/env python3
"""Fetch the hero icons, map images and role icons referenced by the web manifests.

The images themselves are gitignored (see web/heroes/.gitignore, web/maps/.gitignore and
web/roles/.gitignore) — run this after a clone to populate them:

    python3 fetch-assets.py            # fetch anything missing
    python3 fetch-assets.py --force    # re-download everything

Source: the community OverFast API (hero `portrait`, map `screenshot`, role `icon`). The
set of assets to fetch is driven by web/heroes/heroes.json, web/maps/maps.json and
web/roles/roles.json, so adding entry there and re-running is all that's needed to pull
a new icon.

OverFast serves its own images (the map screenshots) from /static/, and its server has been
seen listing one it then answers 404 for. Those are retried from the same path in OverFast's
source repository, where the file comes from.
"""
import argparse
import json
import os
import sys
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
# Lives at the repo root, next to web/, but also works from inside web/ — the assets are always under it.
WEB = HERE if os.path.isdir(os.path.join(HERE, "heroes")) else os.path.join(HERE, "web")
OVERFAST = "https://overfast-api.tekrop.fr"
OVERFAST_SOURCE = "https://raw.githubusercontent.com/TeKrop/overfast-api/main"


def fetch_json(url):
    with urllib.request.urlopen(url) as response:
        return json.load(response)


def manifest_keys(path):
    with open(path) as f:
        return [entry["key"] for entry in json.load(f)]


def fallback_url(url):
    """The same file in OverFast's repository, for an image its own server hosts; else None."""
    prefix = f"{OVERFAST}/static/"
    if not url.startswith(prefix):
        return None
    return f"{OVERFAST_SOURCE}/static/{url[len(prefix):]}"


def download(url, dest):
    """Fetch url to dest, falling back to OverFast's repository. Returns the URL that worked."""
    try:
        urllib.request.urlretrieve(url, dest)
        return url
    except urllib.error.HTTPError:
        fallback = fallback_url(url)
        if not fallback:
            raise
        urllib.request.urlretrieve(fallback, dest)
        return fallback


def sync(name, manifest, out_dir, ext, list_url, image_field, force):
    keys = manifest_keys(manifest)
    images = {item["key"]: item[image_field] for item in fetch_json(list_url)}
    ok = skipped = failed = 0
    for key in keys:
        dest = os.path.join(out_dir, f"{key}.{ext}")
        if not force and os.path.exists(dest):
            skipped += 1
            continue
        url = images.get(key)
        if not url:
            print(f"  {name}: no OverFast entry for '{key}'")
            failed += 1
            continue
        try:
            if download(url, dest) != url:
                print(f"  {name}: '{key}' missing on OverFast, fetched from its repository")
            ok += 1
        except Exception as err:  # network / write error — keep going for the rest
            print(f"  {name}: failed '{key}': {err}")
            failed += 1
    print(f"{name}: {ok} fetched, {skipped} skipped, {failed} failed ({len(keys)} total)")
    return failed


def main():
    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--force", action="store_true",
                        help="re-download even when the file already exists")
    args = parser.parse_args()

    failed = 0
    failed += sync("heroes", os.path.join(WEB, "heroes", "heroes.json"),
                   os.path.join(WEB, "heroes"), "png",
                   f"{OVERFAST}/heroes", "portrait", args.force)
    failed += sync("maps", os.path.join(WEB, "maps", "maps.json"),
                   os.path.join(WEB, "maps"), "jpg",
                   f"{OVERFAST}/maps", "screenshot", args.force)
    failed += sync("roles", os.path.join(WEB, "roles", "roles.json"),
                   os.path.join(WEB, "roles"), "svg",
                   f"{OVERFAST}/roles", "icon", args.force)
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
