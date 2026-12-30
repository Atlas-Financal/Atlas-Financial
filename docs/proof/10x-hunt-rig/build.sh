#!/bin/bash
# build.sh OUTDIR REF : a full clone of the repo at REF, built as Render builds it (minified and packed page files). Never commit or push from it.
set -e; REPO="$(cd "$(dirname "$0")/../../.." && pwd)"; rm -rf "$1"; git clone -q --shared "$REPO" "$1"; cd "$1"; git checkout -q --detach "$2"; git config core.hooksPath /dev/null; ln -s "$REPO/node_modules" node_modules; node scripts/minify-public.js | tail -1; ls .git/atlas-public-packed | wc -l
