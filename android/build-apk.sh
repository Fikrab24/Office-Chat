#!/bin/bash
# Builds and signs OfficeConnect.apk without Android Studio.
# Needs (Ubuntu/Debian): openjdk-17-jdk-headless aapt apksigner zipalign dalvik-exchange, and an android.jar (API 33).
set -e
cd "$(dirname "$0")"
JAR="${ANDROID_JAR:-/tmp/android33.jar}"
KS="${KEYSTORE:-office-connect-signing-key.jks}"
STOREPASS="${KS_PASS:?set KS_PASS (the keystore password)}"
rm -rf build gen && mkdir -p build/classes gen
aapt package -f -m -J gen -M AndroidManifest.xml -S res -I "$JAR" --min-sdk-version 23 --target-sdk-version 33 --version-code "${VERSION_CODE:-1}" --version-name "${VERSION_NAME:-1.0}" -F build/res.apk
javac --release 8 -Xlint:-options -encoding UTF-8 -classpath "$JAR" -d build/classes $(find gen src -name '*.java')
dalvik-exchange --dex --min-sdk-version=23 --output=build/classes.dex build/classes
cp build/res.apk build/unsigned.apk
(cd build && aapt add unsigned.apk classes.dex >/dev/null)
zipalign -f -p 4 build/unsigned.apk build/aligned.apk
apksigner sign --ks "$KS" --ks-pass "pass:$STOREPASS" --key-pass "pass:$STOREPASS" --out OfficeConnect.apk build/aligned.apk
apksigner verify --verbose OfficeConnect.apk | head -8
ls -la OfficeConnect.apk
