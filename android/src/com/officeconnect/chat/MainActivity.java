package com.officeconnect.chat;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.PowerManager;
import android.provider.Settings;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.SslErrorHandler;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import java.net.URLDecoder;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Office Connect for Android: a native shell around the company's Office Connect web app.
 * The server address is entered once; everything else (chat, help desk, library) is the same app as in the browser.
 */
public class MainActivity extends Activity {
    private static final String PREFS = "office_connect";
    private static final String K_SERVER = "server";
    private static final String K_TRUST = "trusted_hosts";
    private static final String K_BATT = "battery_asked";
    private static final int REQ_FILE = 1, REQ_AUDIO = 2, REQ_NOTIF = 3, REQ_STORAGE = 4;
    private static final int BRAND = Color.parseColor("#4f46e5");

    static boolean visible = false;

    private WebView web;
    private FrameLayout root;
    private LinearLayout setupView, errorView;
    private EditText serverInput;
    private TextView errorText, setupHint;
    private ValueCallback<Uri[]> fileCallback;
    private PermissionRequest pendingWebPermission;
    private String[] pendingDownload; // url, contentDisposition, mime
    private String serverUrl = "";

    // ------------------------------------------------------------------ lifecycle
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        if (Build.VERSION.SDK_INT >= 21) {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
            getWindow().setStatusBarColor(BRAND);
        }
        Notifier.ensureChannels(this);
        root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#f3f5fa"));
        setContentView(root);

        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#f3f5fa"));
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        configureWebView();
        buildSetupView();
        buildErrorView();

        serverUrl = prefs().getString(K_SERVER, "");
        if (serverUrl.length() > 0) openServer(); else showSetup(null);
    }

    @Override protected void onResume() { super.onResume(); visible = true; }
    @Override protected void onPause() { super.onPause(); visible = false; CookieManager.getInstance().flush(); }

    @Override
    protected void onNewIntent(Intent intent) { super.onNewIntent(intent); setIntent(intent); }

    @Override
    protected void onDestroy() {
        if (isFinishing()) KeepAliveService.stop(this);
        if (web != null) { web.stopLoading(); web.setWebChromeClient(null); web.setWebViewClient(null); root.removeView(web); web.destroy(); web = null; }
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (setupView.getVisibility() == View.VISIBLE) { if (serverUrl.length() > 0) { setupView.setVisibility(View.GONE); } else { finish(); } return; }
        if (errorView.getVisibility() == View.VISIBLE) { moveTaskToBack(true); return; }
        if (web != null && web.canGoBack()) { web.goBack(); return; }
        moveTaskToBack(true); // keep the connection alive instead of closing the app
    }

    // ------------------------------------------------------------------ web view
    private void configureWebView() {
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setUserAgentString(s.getUserAgentString() + " OfficeConnectApp/1.0");
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        CookieManager.getInstance().setAcceptCookie(true);
        web.addJavascriptInterface(new Bridge(), "OfficeApp");

        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) { return handleUrl(r.getUrl()); }
            @Override @SuppressWarnings("deprecation") public boolean shouldOverrideUrlLoading(WebView v, String url) { return handleUrl(Uri.parse(url)); }
            @Override public void onPageFinished(WebView v, String url) { errorView.setVisibility(View.GONE); CookieManager.getInstance().flush(); }
            @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                if (r.isForMainFrame()) showError("Cannot reach the server.\n" + e.getDescription());
            }
            @Override public void onReceivedSslError(final WebView v, final SslErrorHandler handler, final SslError error) {
                final String host = Uri.parse(error.getUrl()).getHost();
                if (host != null && isTrusted(host)) { handler.proceed(); return; }
                if (host == null || !host.equalsIgnoreCase(Uri.parse(serverUrl).getHost())) { handler.cancel(); return; }
                new AlertDialog.Builder(MainActivity.this)
                    .setTitle("Security certificate not trusted")
                    .setMessage("Your phone does not trust the security certificate of " + host + ".\n\nThis is normal for a company server that uses its own certificate. Only continue if your IT administrator gave you this address.")
                    .setCancelable(false)
                    .setPositiveButton("Trust and continue", new DialogInterface.OnClickListener() {
                        public void onClick(DialogInterface d, int w) { trust(host); handler.proceed(); }
                    })
                    .setNegativeButton("Cancel", new DialogInterface.OnClickListener() {
                        public void onClick(DialogInterface d, int w) { handler.cancel(); showError("The connection was not trusted."); }
                    }).show();
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = cb;
                try { startActivityForResult(params.createIntent(), REQ_FILE); }
                catch (ActivityNotFoundException e) { fileCallback = null; cb.onReceiveValue(null); return false; }
                return true;
            }
            @Override public void onPermissionRequest(final PermissionRequest req) {
                runOnUiThread(new Runnable() { public void run() { handleWebPermission(req); } });
            }
        });

        web.setDownloadListener(new android.webkit.DownloadListener() {
            @Override public void onDownloadStart(String url, String ua, String cd, String mime, long len) { startDownload(url, cd, mime); }
        });
    }

    private boolean handleUrl(Uri u) {
        String scheme = u.getScheme() == null ? "" : u.getScheme().toLowerCase();
        String host = u.getHost();
        String mine = Uri.parse(serverUrl).getHost();
        if ((scheme.equals("http") || scheme.equals("https")) && host != null && mine != null && host.equalsIgnoreCase(mine)) return false; // stay in the app
        try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (ActivityNotFoundException ignored) { }
        return true; // links to other sites, phone numbers and e-mail open in the proper app
    }

    private void openServer() {
        setupView.setVisibility(View.GONE);
        errorView.setVisibility(View.GONE);
        web.loadUrl(serverUrl);
    }

    // ------------------------------------------------------------------ trust for company certificates
    private boolean isTrusted(String host) {
        for (String h : prefs().getString(K_TRUST, "").split(",")) if (h.equalsIgnoreCase(host)) return true;
        return false;
    }
    private void trust(String host) {
        String cur = prefs().getString(K_TRUST, "");
        prefs().edit().putString(K_TRUST, cur.length() == 0 ? host : cur + "," + host).apply();
    }

    // ------------------------------------------------------------------ permissions and chooser results
    private void handleWebPermission(PermissionRequest req) {
        boolean wantsMic = false;
        for (String r : req.getResources()) if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r)) wantsMic = true;
        String origin = req.getOrigin() == null ? "" : req.getOrigin().getHost();
        String mine = Uri.parse(serverUrl).getHost();
        if (!wantsMic || origin == null || mine == null || !origin.equalsIgnoreCase(mine)) { req.deny(); return; }
        if (Build.VERSION.SDK_INT < 23 || checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            req.grant(new String[] { PermissionRequest.RESOURCE_AUDIO_CAPTURE });
        } else {
            if (pendingWebPermission != null) pendingWebPermission.deny();
            pendingWebPermission = req;
            requestPermissions(new String[] { Manifest.permission.RECORD_AUDIO }, REQ_AUDIO);
        }
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
        boolean ok = results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED;
        if (code == REQ_AUDIO && pendingWebPermission != null) {
            if (ok) pendingWebPermission.grant(new String[] { PermissionRequest.RESOURCE_AUDIO_CAPTURE }); else pendingWebPermission.deny();
            pendingWebPermission = null;
        } else if (code == REQ_STORAGE && pendingDownload != null) {
            String[] p = pendingDownload; pendingDownload = null;
            if (ok) startDownload(p[0], p[1], p[2]); else toast("Allow storage access to save files.");
        }
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        if (req == REQ_FILE && fileCallback != null) {
            Uri[] out = res == RESULT_OK ? WebChromeClient.FileChooserParams.parseResult(res, data) : null;
            fileCallback.onReceiveValue(out);
            fileCallback = null;
            return;
        }
        super.onActivityResult(req, res, data);
    }

    // ------------------------------------------------------------------ downloads (original file name, saved in Downloads)
    private static String fileNameFrom(String url, String cd, String mime) {
        String name = null;
        if (cd != null) {
            Matcher m = Pattern.compile("filename\\*\\s*=\\s*(?:UTF-8|utf-8)''([^;]+)").matcher(cd);
            if (m.find()) { try { name = URLDecoder.decode(m.group(1).trim().replace("+", "%2B"), "UTF-8"); } catch (Exception ignored) { } }
        }
        if (name == null || name.length() == 0) name = URLUtil.guessFileName(url, cd, mime);
        name = name.replaceAll("[\\\\/:*?\"<>|]", "_").trim();
        return name.length() == 0 ? "download" : name;
    }

    private void startDownload(String url, String cd, String mime) {
        if (Build.VERSION.SDK_INT < 29 && Build.VERSION.SDK_INT >= 23 && checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
            pendingDownload = new String[] { url, cd, mime };
            requestPermissions(new String[] { Manifest.permission.WRITE_EXTERNAL_STORAGE }, REQ_STORAGE);
            return;
        }
        try {
            String name = fileNameFrom(url, cd, mime);
            DownloadManager.Request r = new DownloadManager.Request(Uri.parse(url));
            String cookie = CookieManager.getInstance().getCookie(url);
            if (cookie != null) r.addRequestHeader("Cookie", cookie);
            r.addRequestHeader("User-Agent", web.getSettings().getUserAgentString());
            if (mime != null && mime.length() > 0) r.setMimeType(mime);
            r.setTitle(name);
            r.setDescription("Office Connect");
            r.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            r.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name);
            ((DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE)).enqueue(r);
            toast("Downloading " + name + "\nIt will be saved in your Downloads folder.");
        } catch (Throwable t) {
            toast("Could not download the file: " + t.getMessage());
        }
    }

    // ------------------------------------------------------------------ JavaScript bridge (only our own server's pages can reach it)
    private class Bridge {
        @JavascriptInterface public void notify(final String title, final String body, final boolean urgent, final String tag) {
            if (!visible) Notifier.show(MainActivity.this, title, body, urgent, tag);
        }
        @JavascriptInterface public void setSignedIn(final boolean on) {
            runOnUiThread(new Runnable() { public void run() { onSignedIn(on); } });
        }
        @JavascriptInterface public void changeServer() {
            runOnUiThread(new Runnable() { public void run() { showSetup(null); } });
        }
        @JavascriptInterface public String version() { return "1.0"; }
    }

    private void onSignedIn(boolean on) {
        if (!on) { KeepAliveService.stop(this); return; }
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[] { "android.permission.POST_NOTIFICATIONS" }, REQ_NOTIF);
        }
        KeepAliveService.start(this);
        askBatteryOptimization();
    }

    private void askBatteryOptimization() {
        if (Build.VERSION.SDK_INT < 23 || prefs().getBoolean(K_BATT, false)) return;
        final PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        if (pm == null || pm.isIgnoringBatteryOptimizations(getPackageName())) return;
        prefs().edit().putBoolean(K_BATT, true).apply();
        new AlertDialog.Builder(this)
            .setTitle("Receive messages in the background")
            .setMessage("To get message alerts while your screen is off, allow Office Connect to run in the background. You can change this later in the phone settings.")
            .setPositiveButton("Allow", new DialogInterface.OnClickListener() {
                public void onClick(DialogInterface d, int w) {
                    try { startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName()))); } catch (Throwable ignored) { }
                }
            })
            .setNegativeButton("Not now", null).show();
    }

    // ------------------------------------------------------------------ simple native screens
    private SharedPreferences prefs() { return getSharedPreferences(PREFS, MODE_PRIVATE); }
    private int dp(int v) { return (int) (v * getResources().getDisplayMetrics().density + 0.5f); }
    private void toast(String m) { Toast.makeText(this, m, Toast.LENGTH_LONG).show(); }

    private Button button(String text, boolean primary) {
        Button b = new Button(this);
        b.setText(text);
        b.setAllCaps(false);
        b.setTextSize(16);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        GradientDrawable g = new GradientDrawable();
        g.setCornerRadius(dp(12));
        if (primary) { g.setColor(BRAND); b.setTextColor(Color.WHITE); } else { g.setColor(Color.WHITE); g.setStroke(dp(1), Color.parseColor("#cbd5e1")); b.setTextColor(Color.parseColor("#0f172a")); }
        b.setBackground(g);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(50));
        lp.topMargin = dp(12);
        b.setLayoutParams(lp);
        return b;
    }

    private TextView label(String text, int sp, int color, boolean bold) {
        TextView t = new TextView(this);
        t.setText(text); t.setTextSize(sp); t.setTextColor(color); t.setGravity(Gravity.CENTER);
        if (bold) t.setTypeface(Typeface.DEFAULT_BOLD);
        return t;
    }

    private LinearLayout card() {
        LinearLayout l = new LinearLayout(this);
        l.setOrientation(LinearLayout.VERTICAL);
        l.setGravity(Gravity.CENTER_HORIZONTAL);
        l.setPadding(dp(28), dp(28), dp(28), dp(28));
        l.setBackgroundColor(Color.parseColor("#f3f5fa"));
        return l;
    }

    private void buildSetupView() {
        setupView = card();
        setupView.setGravity(Gravity.CENTER);
        setupView.addView(label("Office Connect", 26, Color.parseColor("#0f172a"), true));
        TextView sub = label("Enter the address of your company's Office Chat.\nYour IT administrator can tell you.", 15, Color.parseColor("#64748b"), false);
        sub.setPadding(0, dp(8), 0, dp(20));
        setupView.addView(sub);
        serverInput = new EditText(this);
        serverInput.setHint("https://chat.yourcompany.com");
        serverInput.setSingleLine(true);
        serverInput.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        serverInput.setImeOptions(EditorInfo.IME_ACTION_GO);
        serverInput.setTextSize(16);
        serverInput.setBackgroundColor(Color.WHITE);
        serverInput.setPadding(dp(14), dp(12), dp(14), dp(12));
        setupView.addView(serverInput, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(52)));
        setupHint = label("", 13, Color.parseColor("#dc2626"), false);
        setupHint.setPadding(0, dp(8), 0, 0);
        setupView.addView(setupHint);
        Button go = button("Connect", true);
        setupView.addView(go);
        go.setOnClickListener(new View.OnClickListener() { public void onClick(View v) { connectFromInput(); } });
        serverInput.setOnEditorActionListener(new TextView.OnEditorActionListener() {
            public boolean onEditorAction(TextView v, int a, android.view.KeyEvent e) { connectFromInput(); return true; }
        });
        root.addView(setupView, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setupView.setVisibility(View.GONE);
    }

    private void connectFromInput() {
        String v = serverInput.getText().toString().trim();
        if (v.length() == 0 || v.contains(" ")) { setupHint.setText("Please type the server address."); return; }
        if (!v.matches("^[a-zA-Z][a-zA-Z0-9+.-]*://.*")) v = "https://" + v;
        while (v.endsWith("/")) v = v.substring(0, v.length() - 1);
        Uri u = Uri.parse(v);
        if (u.getHost() == null || (!"http".equals(u.getScheme()) && !"https".equals(u.getScheme()))) { setupHint.setText("That does not look like a web address."); return; }
        serverUrl = v;
        prefs().edit().putString(K_SERVER, serverUrl).apply();
        ((android.view.inputmethod.InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE)).hideSoftInputFromWindow(serverInput.getWindowToken(), 0);
        openServer();
    }

    private void showSetup(String message) {
        serverInput.setText(serverUrl);
        setupHint.setText(message == null ? "" : message);
        errorView.setVisibility(View.GONE);
        setupView.setVisibility(View.VISIBLE);
        setupView.bringToFront();
    }

    private void buildErrorView() {
        errorView = card();
        errorView.setGravity(Gravity.CENTER);
        errorView.addView(label("Cannot connect", 22, Color.parseColor("#0f172a"), true));
        errorText = label("", 14, Color.parseColor("#64748b"), false);
        errorText.setPadding(0, dp(10), 0, dp(14));
        errorView.addView(errorText);
        Button retry = button("Try again", true);
        Button change = button("Change server address", false);
        errorView.addView(retry);
        errorView.addView(change);
        retry.setOnClickListener(new View.OnClickListener() { public void onClick(View v) { errorView.setVisibility(View.GONE); web.reload(); } });
        change.setOnClickListener(new View.OnClickListener() { public void onClick(View v) { showSetup(null); } });
        root.addView(errorView, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        errorView.setVisibility(View.GONE);
    }

    private void showError(String msg) {
        errorText.setText(msg + "\n\nCheck that you are connected to the internet or the office Wi-Fi.");
        errorView.setVisibility(View.VISIBLE);
        errorView.bringToFront();
    }
}
