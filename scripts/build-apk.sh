#!/bin/bash
set -euo pipefail

# 1. Build & harden web bundle (Vite + terser minification/mangling, no source maps)
npm run build
node scripts/protect-web.mjs

# 2. Install Capacitor 6 locally in CI workspace (without polluting package.json permanently)
npm install --legacy-peer-deps --no-save @capacitor/core@6 @capacitor/cli@6 @capacitor/android@6

# 3. Create hardened Capacitor config (WebView remote debugging disabled!)
cat > capacitor.config.json <<'EOF'
{
  "appId": "com.chess.parlor",
  "appName": "Chess",
  "webDir": "dist",
  "bundledWebRuntime": false,
  "android": {
    "allowMixedContent": false,
    "webContentsDebuggingEnabled": false,
    "backgroundColor": "#0D0F12"
  },
  "server": {
    "androidScheme": "https"
  }
}
EOF

# 4. Initialize Android project
rm -rf android
npx cap add android

# 5. Harden AndroidManifest.xml (portrait lock + disable adb backup)
MANIFEST="android/app/src/main/AndroidManifest.xml"
grep -q 'android:screenOrientation' "$MANIFEST" || \
  sed -i 's/<activity /<activity android:screenOrientation="portrait" /' "$MANIFEST"
if grep -q 'android:allowBackup=' "$MANIFEST"; then
  sed -i 's/android:allowBackup="true"/android:allowBackup="false"/' "$MANIFEST"
else
  sed -i 's/<application /<application android:allowBackup="false" /' "$MANIFEST"
fi

# 6. Enable R8/ProGuard shrinking, optimization, obfuscation + release signing
cat > android/app/proguard-rules.pro <<'EOF'
# Keep Capacitor core & WebView JS bridge intact under R8
-keepattributes *Annotation*,JavascriptInterface,Signature
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
-keep public class * extends com.getcapacitor.Plugin
-keep class com.getcapacitor.** { *; }
-keep class com.chess.parlor.** { *; }
-dontwarn okhttp3.**
-dontwarn javax.annotation.**
EOF

N="${GITHUB_RUN_NUMBER:-1}"
VER_NAME="${APP_VERSION_NAME:-1.0.$N}"

KEYSTORE_PATH="${RUNNER_TEMP:-/tmp}/chess-release.p12"
if [ -n "${RELEASE_KEYSTORE_BASE64:-}" ]; then
  echo "$RELEASE_KEYSTORE_BASE64" | base64 -d > "$KEYSTORE_PATH"
  KS_PASS="$RELEASE_KEYSTORE_PASSWORD"
  KEY_ALIAS="$RELEASE_KEY_ALIAS"
  KEY_PASS="$RELEASE_KEY_PASSWORD"
  echo "Using persistent release keystore from GitHub Secrets"
else
  KS_PASS="Ch3ss$(openssl rand -hex 12)"
  KEY_ALIAS="chessrelease"
  KEY_PASS="$KS_PASS"
  keytool -genkeypair -v \
    -keystore "$KEYSTORE_PATH" \
    -storetype PKCS12 \
    -alias "$KEY_ALIAS" \
    -keyalg RSA -keysize 2048 -validity 10000 \
    -storepass "$KS_PASS" -keypass "$KEY_PASS" \
    -dname "CN=Chess Parlor, O=Independent, C=US" >/dev/null 2>&1
  echo "Generated ephemeral release PKCS12 keystore (set RELEASE_KEYSTORE_BASE64 secret for cross-version updates)"
fi

GRADLE="android/app/build.gradle"
sed -i -E "s/versionCode [0-9]+/versionCode $N/" "$GRADLE"
sed -i -E "s/versionName \"[^\"]*\"/versionName \"$VER_NAME\"/" "$GRADLE"

export KS_PATH="$KEYSTORE_PATH" KS_PASS KEY_ALIAS KEY_PASS

node -e "
const fs = require('fs');
const gradlePath = process.argv[1];
let g = fs.readFileSync(gradlePath, 'utf8');
// Remove default release minifyEnabled false so release block below applies cleanly
g = g.replace(/minifyEnabled\s+false/g, 'minifyEnabled true');
const signingBlock = \`
android {
    signingConfigs {
        release {
            storeFile file(System.getenv('KS_PATH'))
            storePassword System.getenv('KS_PASS')
            keyAlias System.getenv('KEY_ALIAS')
            keyPassword System.getenv('KEY_PASS')
        }
    }
    buildTypes {
        release {
            signingConfig signingConfigs.release
            minifyEnabled true
            shrinkResources true
            debuggable false
            setProguardFiles([getDefaultProguardFile('proguard-android-optimize.txt'), 'proguard-rules.pro'])
        }
    }
}
\`;
fs.writeFileSync(gradlePath, g + signingBlock, 'utf8');
" "$GRADLE"

# 7. Generate crisp Android adaptive + legacy launcher icons from public/assets/app_icon.png
if [ -f public/assets/app_icon.png ]; then
  R="android/app/src/main/res"
  mkdir -p "$R/drawable-nodpi" "$R/values" "$R/mipmap-anydpi-v26"
  printf '%s' '<resources><color name="chess_bg">#0D0F12</color></resources>' > "$R/values/chess_icon.xml"
  python3 - <<'PY'
from PIL import Image
import os

src = Image.open("public/assets/app_icon.png").convert("RGBA")
R = "android/app/src/main/res"

# Adaptive foreground (432x432 with safe-zone padding)
fg = Image.new("RGBA", (432, 432), (0, 0, 0, 0))
inner = src.resize((304, 304), Image.LANCZOS)
fg.paste(inner, ((432 - 304) // 2, (432 - 304) // 2), inner)
fg.save(f"{R}/drawable-nodpi/chess_fg.png")

sizes = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}
for den, sz in sizes.items():
    d = f"{R}/mipmap-{den}"
    os.makedirs(d, exist_ok=True)
    im = src.resize((sz, sz), Image.LANCZOS)
    im.save(f"{d}/ic_launcher.png")
    im.save(f"{d}/ic_launcher_round.png")
PY
  for n in ic_launcher ic_launcher_round; do
    printf '%s' '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android"><background android:drawable="@color/chess_bg"/><foreground android:drawable="@drawable/chess_fg"/></adaptive-icon>' > "$R/mipmap-anydpi-v26/$n.xml"
  done
fi

# 8. Sync hardened dist/ & assemble signed release APK
npx cap sync android
chmod +x android/gradlew
(cd android && ./gradlew assembleRelease --no-daemon)

cp android/app/build/outputs/apk/release/app-release.apk Chess.apk
rm -f "$KEYSTORE_PATH"
ls -lh Chess.apk
