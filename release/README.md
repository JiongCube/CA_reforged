# 0.4.0 预构建产物

本目录是 **0.4.0** 的构建产物（`*.apk` 被 `.gitignore` 忽略，不会进入 git 仓库；上传 GitHub 时请用 Releases 附件）。

| 文件 | 大小 | 说明 |
| --- | --- | --- |
| `命令助手-0.4.0-debug.apk` | 约 5.2 MB | Debug 版：未混淆、含调试信息，Android 默认 debug 证书签名，可直接安装测试 |
| `命令助手-0.4.0-release.apk` | 约 3.8 MB | Release 版：R8 混淆 + 正式版压缩脚本；**使用 Android debug 证书签名**（仅为方便直接安装验证，长期分发请按下方步骤用你自己的 keystore 重签） |
| `命令助手-0.4.0-release-unsigned.apk` | 约 3.8 MB | Release 未签名版：供你用自己的发布密钥签名后分发 |

SHA-256：

```
b31456dc64a65f58cfe05b53f6cd296702a3736a7ab8a5832fce18df0075e117  命令助手-0.4.0-debug.apk
6a3b51d0f1e789b5d1408f94ab9698095a279a819786ba6f49dacc306110b8c6  命令助手-0.4.0-release.apk
3ff954c1ce4545d23a847255f13161533ad531217f7d59049b7bc3068d131f71  命令助手-0.4.0-release-unsigned.apk
```

## 构建环境

- JDK 17（Temurin 17.0.21）、Gradle 7.4（wrapper）、Android Gradle Plugin 7.3.1
- Android SDK：`platforms;android-32`、`build-tools;32.0.0`
- CHelper 原生资源：取自 CHelper 26.3.0 发布 APK（`lib/arm64-v8a/libCHelperAndroid.so`、`assets/cpack/*.cpack`、`assets/old2new/old2new.dat`、`assets/rawtext/*`）
- APK 内 `assets/script.js`：debug 版为未压缩脚本的 gzip（`shellPrepareDebug`），release 版为正式构建壳脚本的 gzip（`buildRelease` + `gzip`）

## 使用你自己的密钥签名（正式发布）

```bash
# 1) 生成 keystore（若已有则跳过）
keytool -genkeypair -v -keystore release.keystore -alias your_alias -keyalg RSA -keysize 2048 -validity 36500

# 2) 对齐 + 签名（build-tools 的 apksigner）
$ANDROID_SDK/build-tools/32.0.0/zipalign -p -f 4 命令助手-0.4.0-release-unsigned.apk aligned.apk
$ANDROID_SDK/build-tools/32.0.0/apksigner sign \
  --ks release.keystore --ks-key-alias your_alias \
  --out 命令助手-0.4.0-release-signed.apk aligned.apk
```

## 重新构建

```bash
cd ca
node ../cabuildtools/main.js buildRelease
gzip -n -c "build/dist/命令助手(2026-12-26).js" > ../cadroid/app/src/main/assets/script.js
cd ../cadroid
JAVA_HOME=/path/to/jdk17 ./gradlew assembleRelease
# → app/build/outputs/apk/release/app-release-unsigned.apk
```

> 也可用 `cabuild shellBuildRelease` 走完整流程（需按 README 配置 `ca/config/shell.toml` 与本机签名环境）。

## 已知说明

- Release 版使用了 debug 签名以便直接安装；若你在手机上已装过其它 key 签名的 0.4.0，覆盖安装前需先卸载旧包。
- 0.4.0 的 CHelper 原生引擎（Alpha，可选）资源来自 CHelper 26.3.0 发布包，与 `CHelperBridge` 的 `yancey.chelper.core.CHelperCore` 接口一致；若你的 CHelper 数据版本更新，可自行替换 `cadroid/app/src/main/assets/cpack/`。
- 由于本环境没有 Android 设备 / 模拟器，APK 的验证为静态验证（APK 结构、签名、`assets/script.js` 解压校验、同一份 JS 在 ca-web 以相同核心逻辑的浏览器端到端验证）；首次在真机运行如遇问题请带 logcat 反馈。
