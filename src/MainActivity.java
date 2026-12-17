package net.local.physicstrainer;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.graphics.Color;
import android.view.View;
import android.view.WindowManager;
import android.os.Bundle;
import android.os.Build;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.provider.Settings;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebResourceRequest;
import android.webkit.WebViewClient;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.Arrays;
import java.util.concurrent.atomic.AtomicBoolean;
import java.net.HttpURLConnection;
import java.net.URL;
import org.json.JSONArray;
import org.json.JSONObject;
import android.webkit.WebChromeClient;
import android.webkit.WebView;

public final class MainActivity extends Activity {
    private static final int PICK_TEST = 1;
    private static final int UPDATE_PERMISSION = 2;
    private ValueCallback<Uri[]> pendingSelection;
    private static final String APP_PAGE = "file:///android_asset/index.html";
    private static final String GITHUB_API =
            "https://api.github.com/repos/deco9er/my-test-by-deco9er";
    private static final String RELEASE_API = GITHUB_API + "/releases/latest";
    private static final String RELEASE_DOWNLOAD =
            "https://github.com/deco9er/my-test-by-deco9er/releases/download/";
    private static final String APK_NAME = UpdateApkProvider.APK;
    private static final int MAX_APK = 64 * 1024 * 1024;
    private final AtomicBoolean downloading = new AtomicBoolean();
    private final AtomicBoolean checking = new AtomicBoolean();
    private volatile String downloadedUrl;
    private volatile String downloadUrl;
    private WebView view;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setStatusBarColor(0xFFF8F9FF);
        getWindow().setNavigationBarColor(0xFFEFF0F8);
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);

        view = new WebView(this);
        view.getSettings().setJavaScriptEnabled(true);
        view.getSettings().setDomStorageEnabled(true);
        view.getSettings().setAllowFileAccess(false);
        view.getSettings().setBlockNetworkLoads(true);
        view.getSettings().setSupportZoom(false);
        view.getSettings().setBuiltInZoomControls(false);
        view.getSettings().setDisplayZoomControls(false);
        view.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView webView, WebResourceRequest request) {
                return !APP_PAGE.equals(request.getUrl().toString());
            }
        });
        view.addJavascriptInterface(new ReleaseUpdates(), "AndroidUpdates");
        view.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView webView,
                    ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (pendingSelection != null) pendingSelection.onReceiveValue(null);
                pendingSelection = callback;
                Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                picker.setType("*/*");
                picker.addCategory(Intent.CATEGORY_OPENABLE);
                try {
                    startActivityForResult(picker, PICK_TEST);
                } catch (android.content.ActivityNotFoundException e) {
                    pendingSelection = null;
                    callback.onReceiveValue(null);
                }
                return true;
            }
        });
        setContentView(view);
        view.loadUrl(APP_PAGE);
    }

    private final class ReleaseUpdates {
        @JavascriptInterface public void theme(String surface, String navigation, boolean dark) {
            runOnUiThread(() -> {
                try {
                    view.getRootView().setBackgroundColor(Color.parseColor(surface));
                    getWindow().setStatusBarColor(Color.parseColor(surface));
                    getWindow().setNavigationBarColor(Color.parseColor(navigation));
                } catch (IllegalArgumentException ignored) {
                    int fallback = dark ? 0xFF121318 : 0xFFF8F9FF;
                    getWindow().setStatusBarColor(fallback);
                    getWindow().setNavigationBarColor(fallback);
                }
                View decor = getWindow().getDecorView();
                int lightBars = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
                int flags = decor.getSystemUiVisibility() & ~lightBars;
                decor.setSystemUiVisibility(dark ? flags : flags | lightBars);
            });
        }

        @JavascriptInterface public void report(String channel) {
            final String contact;
            final Intent intent;
            if ("email".equals(channel)) {
                contact = "deco9er@proton.me";
                intent = new Intent(Intent.ACTION_SENDTO,
                        Uri.parse("mailto:" + contact + "?subject=MyTest%20-%20bug%20report"));
            } else if ("telegram".equals(channel)) {
                contact = "@predldeco9erbot";
                intent = new Intent(Intent.ACTION_VIEW, Uri.parse("https://t.me/predldeco9erbot"));
            } else {
                return;
            }
            runOnUiThread(() -> {
                try {
                    startActivity(intent);
                } catch (android.content.ActivityNotFoundException e) {
                    view.evaluateJavascript("window.onReportUnavailable?.(" + JSONObject.quote(contact) + ")", null);
                }
            });
        }

        @JavascriptInterface public void check(boolean automatic) {
            if (!checking.compareAndSet(false, true)) return;
            new Thread(() -> {
                downloadUrl = null;
                try {
                    JSONObject release = githubJson(RELEASE_API);
                    String current = getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
                    String tag = release.getString("tag_name");
                    String version = tag.startsWith("v") ? tag.substring(1) : tag;
                    if (!isNewer(version, current)) {
                        updateStatus("Установлена последняя версия " + current + ".", false);
                        return;
                    }
                    String expected = RELEASE_DOWNLOAD + tag + "/" + APK_NAME;
                    JSONArray assets = release.getJSONArray("assets");
                    for (int i = 0; i < assets.length(); i++) {
                        JSONObject asset = assets.getJSONObject(i);
                        if (APK_NAME.equals(asset.optString("name"))
                                && expected.equals(asset.optString("browser_download_url"))) {
                            downloadUrl = expected;
                            JSONObject offer = automatic ? updateOffer(release, tag, version) : null;
                            updateStatus("Доступна версия " + version + ".", true, offer);
                            return;
                        }
                    }
                    updateStatus("Новая версия опубликована, но APK ещё недоступен.", false);
                } catch (Exception e) {
                    updateStatus("Не удалось проверить обновления. Попробуйте позже.", false);
                } finally {
                    checking.set(false);
                }
            }, "release-check").start();
        }

        @JavascriptInterface public void download() {
            String url = downloadUrl;
            if (url == null || !downloading.compareAndSet(false, true)) return;
            updateStatus("Скачиваю APK…", false);
            new Thread(() -> {
                File apk = new File(getCacheDir(), APK_NAME);
                File staging = new File(getCacheDir(), APK_NAME + ".part");
                try {
                    if (!url.equals(downloadedUrl) || !apk.isFile()) {
                        downloadApk(url, staging);
                        verifyApk(staging);
                        android.system.Os.rename(staging.getAbsolutePath(), apk.getAbsolutePath());
                        downloadedUrl = url;
                    }
                    runOnUiThread(() -> openInstaller(true));
                } catch (Exception e) {
                    updateStatus("Не удалось скачать или проверить APK. Попробуйте ещё раз.", true);
                } finally {
                    staging.delete();
                    downloading.set(false);
                }
            }, "release-download").start();
        }
    }

    private void openInstaller(boolean askPermission) {
        if (isFinishing() || isDestroyed()) return;
        try {
            if (!getPackageManager().canRequestPackageInstalls()) {
                updateStatus("APK скачан. Android требует разрешить установку из этого приложения.", true);
                if (askPermission) {
                    Intent settings = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                            Uri.parse("package:" + getPackageName()));
                    startActivityForResult(settings, UPDATE_PERMISSION);
                }
                return;
            }
            Uri uri = Uri.parse("content://" + getPackageName() + ".update" + UpdateApkProvider.PATH);
            Intent install = new Intent(Intent.ACTION_VIEW);
            install.setDataAndType(uri, "application/vnd.android.package-archive");
            install.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivity(install);
            updateStatus("APK проверен. Подтвердите установку в Android.", true);
        } catch (android.content.ActivityNotFoundException e) {
            updateStatus("Android не открыл окно установки APK.", true);
        }
    }

    private void verifyApk(File apk) throws Exception {
        PackageManager manager = getPackageManager();
        int flags = Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES
                : PackageManager.GET_SIGNATURES;
        PackageInfo oldApp = manager.getPackageInfo(getPackageName(), flags);
        PackageInfo newApp = manager.getPackageArchiveInfo(apk.getAbsolutePath(), flags);
        if (newApp == null || !getPackageName().equals(newApp.packageName)
                || !isNewer(newApp.versionName, oldApp.versionName)
                || newApp.versionCode <= oldApp.versionCode) throw new IOException("Unexpected APK package or version");
        Signature[] previous = Build.VERSION.SDK_INT >= 28 && oldApp.signingInfo != null
                ? oldApp.signingInfo.getApkContentsSigners() : oldApp.signatures;
        Signature[] next = Build.VERSION.SDK_INT >= 28 && newApp.signingInfo != null
                ? newApp.signingInfo.getApkContentsSigners() : newApp.signatures;
        if (previous == null || previous.length != 1 || !Arrays.equals(previous, next)) {
            throw new IOException("APK certificate mismatch");
        }
    }

    private static void downloadApk(String initialUrl, File target) throws Exception {
        URL url = new URL(initialUrl);
        for (int hop = 0; hop < 5; hop++) {
            String host = url.getHost();
            if (!"https".equals(url.getProtocol()) || !("github.com".equals(host)
                    || "release-assets.githubusercontent.com".equals(host)
                    || "objects.githubusercontent.com".equals(host))) throw new IOException("Unexpected download host");
            HttpURLConnection connection = (HttpURLConnection) url.openConnection();
            connection.setConnectTimeout(12000);
            connection.setReadTimeout(20000);
            connection.setInstanceFollowRedirects(false);
            try {
                int status = connection.getResponseCode();
                if (status >= 300 && status < 400) {
                    String redirect = connection.getHeaderField("Location");
                    if (redirect == null) throw new IOException("Missing download redirect");
                    url = new URL(url, redirect);
                    continue;
                }
                if (status != 200 || connection.getContentLengthLong() > MAX_APK) {
                    throw new IOException("APK download unavailable");
                }
                try (InputStream input = connection.getInputStream();
                        FileOutputStream output = new FileOutputStream(target)) {
                    byte[] buffer = new byte[16384];
                    long total = 0;
                    for (int count; (count = input.read(buffer)) != -1;) {
                        total += count;
                        if (total > MAX_APK) throw new IOException("APK too large");
                        output.write(buffer, 0, count);
                    }
                }
                return;
            } finally {
                connection.disconnect();
            }
        }
        throw new IOException("Too many download redirects");
    }

    private static JSONObject updateOffer(JSONObject release, String tag, String version) throws Exception {
        JSONObject offer = new JSONObject();
        offer.put("version", version);
        offer.put("notes", release.optString("body"));
        try {
            JSONObject data = githubJson(GITHUB_API + "/commits/" + tag);
            offer.put("commit", data.getJSONObject("commit").optString("message"));
        } catch (Exception ignored) {
            // Release notes are available even if the commit lookup fails.
        }
        return offer;
    }

    private void updateStatus(String message, boolean available) {
        updateStatus(message, available, null);
    }

    private void updateStatus(String message, boolean available, JSONObject offer) {
        String encodedOffer = offer == null ? "null" : offer.toString();
        runOnUiThread(() -> {
            if (!isFinishing() && !isDestroyed() && APP_PAGE.equals(view.getUrl())) {
                view.evaluateJavascript("window.onReleaseCheck(" + JSONObject.quote(message)
                        + "," + available + "," + encodedOffer + ")", null);
            }
        });
    }

    private static JSONObject githubJson(String endpoint) throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL(endpoint).openConnection();
        connection.setUseCaches(false);
        connection.setRequestProperty("Cache-Control", "no-cache");
        connection.setConnectTimeout(8000);
        connection.setReadTimeout(8000);
        connection.setInstanceFollowRedirects(false);
        connection.setRequestProperty("Accept", "application/vnd.github+json");
        try {
            if (connection.getResponseCode() != 200) throw new java.io.IOException("GitHub release unavailable");
            try (InputStream input = connection.getInputStream();
                    ByteArrayOutputStream output = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[4096];
                for (int count; (count = input.read(buffer)) != -1;) {
                    if (output.size() + count > 1024 * 1024) throw new java.io.IOException("Release too large");
                    output.write(buffer, 0, count);
                }
                return new JSONObject(output.toString("UTF-8"));
            }
        } finally {
            connection.disconnect();
        }
    }

    private static boolean isNewer(String candidate, String installed) {
        if (!candidate.matches("[0-9]{1,6}(\\.[0-9]{1,6}){1,2}")) {
            throw new IllegalArgumentException("Invalid release version");
        }
        String[] available = candidate.split("\\.");
        String[] current = installed.split("\\.");
        for (int i = 0; i < 3; i++) {
            int a = i < available.length ? Integer.parseInt(available[i]) : 0;
            int b = i < current.length ? Integer.parseInt(current[i]) : 0;
            if (a != b) return a > b;
        }
        return false;
    }

    @Override protected void onPause() {
        view.evaluateJavascript("window.persistActiveProgress?.()", null);
        super.onPause();
    }

    @Override public void onBackPressed() {
        view.evaluateJavascript("typeof onAppBack === 'function' && onAppBack()", handled -> {
            if (!"true".equals(handled)) super.onBackPressed();
        });
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == UPDATE_PERMISSION && downloadedUrl != null
                && getPackageManager().canRequestPackageInstalls()) openInstaller(false);
        if (requestCode == PICK_TEST && pendingSelection != null) {
            ValueCallback<Uri[]> callback = pendingSelection;
            pendingSelection = null;
            callback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data));
        }
    }
}
