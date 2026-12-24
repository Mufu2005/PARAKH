#!/bin/sh
set -eu
cd "$(dirname "$0")/../../.."
OUT="${PWD}/dist/PARAKH Runner.app"
mkdir -p "${OUT}/Contents/MacOS"
swiftc -parse-as-library -O services/local-runner/macos/RunnerApp.swift -o "${OUT}/Contents/MacOS/PARAKH Runner"
cat > "${OUT}/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>dev.parakh.runner</string>
<key>CFBundleName</key><string>PARAKH Runner</string>
<key>CFBundleExecutable</key><string>PARAKH Runner</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSMinimumSystemVersion</key><string>12.0</string>
</dict></plist>
PLIST
ditto -c -k --sequesterRsrc --keepParent "${OUT}" "${PWD}/dist/PARAKH-Runner-macOS.zip"
