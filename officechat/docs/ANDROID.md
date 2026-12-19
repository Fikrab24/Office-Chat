# Android app

`public/app/OfficeConnect.apk` (version 1.1, minimum Android 6.0, signed with the release key) is a native shell around the site.

## Install on a phone
1. On the phone open the **setup page** `http://SERVER-IP:3080` (or `http://your-name:3080`) and tap **Download Office Connect for Android**.
   (With HTTPS enabled this page is plain http on purpose, so it opens without a certificate warning. The login page also shows a "Get the Android app" link.)
2. Open the downloaded file. Android asks to allow installs from the browser: allow once. If Play Protect says the app is not scanned, choose **Install anyway**.
3. First start: type the server address, for example `https://officechat.local`. If the office uses its own certificate the app asks once whether to trust the server.
4. Sign in. The sign-in is kept for 12 hours.
If a phone has the retired 1.0 build, uninstall it first (the signing key changed).

## What it provides
Chat, Help Desk, IT Library, calendar; file and photo upload; voice messages (needs an `https://` address); downloads saved in the phone's
Downloads folder with the original name; native notifications (urgent messages use a loud channel); a small "connected" notification keeps the
connection alive while the screen is off; pictures open in an in-app viewer; links to other sites open in the browser.

## Notifications and battery
Without Google's push service (not usable for a private server) alerts while a phone sleeps deeply are best effort. To make them reliable:
allow background activity when the app asks, and in the phone settings set the app's battery usage to **Unrestricted** (Xiaomi/Tecno/Infinix/Samsung/Huawei
phones need this). Android 13+ also asks permission to show notifications.

## Build it yourself
```
sudo apt install openjdk-17-jdk-headless aapt apksigner zipalign dalvik-exchange
# download android.jar for API 33 (e.g. from the Sable/android-platforms repository on GitHub)
cd android && ANDROID_JAR=/path/android.jar KEYSTORE=/path/release.jks KS_PASS=... ./build-apk.sh
```
Create your own key once: `keytool -genkeypair -keystore office-connect-release-key.jks -alias officeconnect -keyalg RSA -keysize 2048 -validity 36500`.
**Keep the key and password safe and out of Git.** An update is accepted by phones only if it is signed with the same key and has a higher `versionCode` in `AndroidManifest.xml`.

## Not verified
The APK was built, signed and structure-checked (manifest, permissions, signature schemes v1-v3) and its web integration was tested in a browser
simulation. It has **not** been run on a physical phone or emulator by the author. Try it on 2-3 different phones before rolling out.
