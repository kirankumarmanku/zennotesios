#!/bin/bash
# Zotly on iPhone (this ZenNotes fork): archive and upload to TestFlight from the CLI.
#
# Adapted from ZotlyApp's scripts/testflight.sh. It uploads to the same App Store Connect app
# record (com.kirankumarmanku.ZotlyiOS) with the same team, certificate and three App Store
# profiles, so the same secrets work. The differences: this is a Capacitor app, so the web
# bundle is built and synced into ios/ first, and Xcode builds the CocoaPods workspace.
#
# Usage, on a Mac that has the distribution certificate and the three profiles installed:
#   ASC_KEY_ID=XXXXXXXXXX ASC_ISSUER_ID=xxxxxxxx-xxxx-... ./scripts/testflight.sh
# ZOTLY_SKIP_UPLOAD=1 builds and checks the .ipa without uploading it.
#
# BUILD_NUMBER sets the build number. The TestFlight workflow passes 1000 plus its run number.
# Without it the number is the git commit count, which is lower than any workflow build since
# run 1, so App Store Connect may refuse a local upload unless BUILD_NUMBER is set higher.
set -euo pipefail

: "${ASC_KEY_ID:?Set ASC_KEY_ID to the App Store Connect key ID}"
: "${ASC_ISSUER_ID:?Set ASC_ISSUER_ID to the App Store Connect issuer ID}"

KEY_FILE="$HOME/.appstoreconnect/private_keys/AuthKey_${ASC_KEY_ID}.p8"
if [ "${ZOTLY_SKIP_UPLOAD:-0}" != "1" ] && [ ! -f "$KEY_FILE" ]; then
	echo "Missing App Store Connect key: $KEY_FILE" >&2
	exit 1
fi

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORKSPACE="$ROOT/ios/App/App.xcworkspace"
SCHEME="App"
BUILD_DIR="$ROOT/build/testflight"
ARCHIVE="$BUILD_DIR/App.xcarchive"
EXPORT_DIR="$BUILD_DIR/export"
EXPORT_OPTS="$ROOT/scripts/ExportOptions.plist"
APP_GROUP="group.com.kirankumarmanku.ZotlyiOS"

BUILD_NUMBER="${BUILD_NUMBER:-$(git -C "$ROOT" rev-list --count HEAD)}"
echo "==> Build number: $BUILD_NUMBER"

rm -rf "$BUILD_DIR"
mkdir -p "$BUILD_DIR"

# The web app the native shell loads, and the CocoaPods install. `npm run sync` is
# `vite build && cap sync ios`.
if [ "${ZOTLY_SKIP_WEB:-0}" != "1" ]; then
	echo "==> Building the web app and syncing it into ios/…"
	# `pod install` clones some pods from GitHub, and a clone now and then fails on the
	# runner ("could not read Username"). Try three times before giving up.
	for attempt in 1 2 3; do
		if (cd "$ROOT" && npm run sync); then
			break
		fi
		if [ "$attempt" = 3 ]; then
			echo "==> Sync failed three times; giving up." >&2
			exit 1
		fi
		echo "==> Sync failed (attempt $attempt); trying again in 20 seconds…" >&2
		sleep 20
	done
fi

# Google Drive sync: Google sends the person back to the app by the iOS client's reversed
# id, so it has to be one of the app's URL schemes. Added for this build only.
PLIST="$ROOT/ios/App/App/Info.plist"
if [ -n "${VITE_ZOTLY_GOOGLE_IOS_CLIENT_ID:-}" ]; then
	REVERSED="com.googleusercontent.apps.${VITE_ZOTLY_GOOGLE_IOS_CLIENT_ID%.apps.googleusercontent.com}"
	cp "$PLIST" "$BUILD_DIR/Info.plist.orig"
	trap 'cp "$BUILD_DIR/Info.plist.orig" "$PLIST"' EXIT
	COUNT="$(/usr/libexec/PlistBuddy -c "Print :CFBundleURLTypes" "$PLIST" | grep -c "CFBundleURLName" || true)"
	/usr/libexec/PlistBuddy \
		-c "Add :CFBundleURLTypes:${COUNT} dict" \
		-c "Add :CFBundleURLTypes:${COUNT}:CFBundleURLName string com.googleusercontent.oauth" \
		-c "Add :CFBundleURLTypes:${COUNT}:CFBundleURLSchemes array" \
		-c "Add :CFBundleURLTypes:${COUNT}:CFBundleURLSchemes:0 string ${REVERSED}" \
		"$PLIST"
	echo "==> Google Drive sync: added the URL scheme ${REVERSED}"
else
	echo "==> Google Drive sync: no VITE_ZOTLY_GOOGLE_IOS_CLIENT_ID, so the build shows it as not set up"
fi

echo "==> Archiving (Release)…"
# The Release configs name their App Store profile explicitly (project.pbxproj), so this signs
# with the distribution certificate and keeps the App Group entitlement without an Apple ID.
xcodebuild -workspace "$WORKSPACE" -scheme "$SCHEME" \
	-configuration Release \
	-destination "generic/platform=iOS" \
	-archivePath "$ARCHIVE" \
	CURRENT_PROJECT_VERSION="$BUILD_NUMBER" \
	archive

echo "==> Exporting .ipa…"
xcodebuild -exportArchive \
	-archivePath "$ARCHIVE" \
	-exportPath "$EXPORT_DIR" \
	-exportOptionsPlist "$EXPORT_OPTS"

IPA="$(ls "$EXPORT_DIR"/*.ipa | head -1)"

# Without the App Group the widgets and the share extension install and show nothing.
echo "==> Verifying entitlements survived signing…"
VERIFY_DIR="$BUILD_DIR/verify"; rm -rf "$VERIFY_DIR"; mkdir -p "$VERIFY_DIR"
unzip -q "$IPA" -d "$VERIFY_DIR"
APP_IN_IPA="$(ls -d "$VERIFY_DIR"/Payload/*.app | head -1)"
for target in "$APP_IN_IPA" "$APP_IN_IPA"/PlugIns/*.appex; do
	[ -d "$target" ] || continue
	name="$(basename "$target")"
	if ! codesign -d --entitlements :- "$target" 2>/dev/null | grep -q "$APP_GROUP"; then
		echo "  $name has no App Group entitlement - refusing to upload." >&2
		exit 1
	fi
	echo "  $name: App Group present"
done
rm -rf "$VERIFY_DIR"

if [ "${ZOTLY_SKIP_UPLOAD:-0}" = "1" ]; then
	echo "==> Built $IPA (ZOTLY_SKIP_UPLOAD=1, not uploading)."
	exit 0
fi
echo "==> Uploading $IPA to App Store Connect / TestFlight…"
# Same upload form as ZotlyApp: Xcode 26's current altool fails to resolve the app from its
# bundle ID, and the legacy implementation accepts the IPA with API-key auth.
xcrun altool --upload-app --type ios --file "$IPA" \
	--apiKey "$ASC_KEY_ID" --apiIssuer "$ASC_ISSUER_ID" \
	--use-old-altool

echo "==> Done. Build $BUILD_NUMBER uploaded. It appears in TestFlight after Apple's processing."
