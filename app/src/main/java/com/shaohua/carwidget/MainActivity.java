package com.shaohua.carwidget;

import android.app.Activity;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/** 车控主页：全屏 WebView 加载内嵌面板，本地代理负责连 HA。 */
public class MainActivity extends Activity {

    private LocalServer server;
    private WebView web;
    private boolean firstResume = true;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        try {
            server = new LocalServer(this);
        } catch (Exception e) {
            // 极端情况下端口不可用，退回配置页避免白屏
            startActivity(new Intent(this, ConfigActivity.class));
            finish();
            return;
        }

        web = new WebView(this);
        setContentView(web);
        web.setBackgroundColor(0xFF000000);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        if (Build.VERSION.SDK_INT >= 21) {
            s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        }
        s.setMediaPlaybackRequiresUserGesture(true);

        web.setWebViewClient(new WebViewClient());
        web.addJavascriptInterface(new Bridge(), "CarNative");

        // 全屏沉浸，隐藏系统栏留白
        web.setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN);

        web.loadUrl("http://127.0.0.1:" + server.getPort() + "/index.html?app=1");

        // 首次安装未配置时，先引导到设置页
        if (Prefs.getUrl(this).isEmpty() || Prefs.getToken(this).isEmpty()) {
            startActivity(new Intent(this, ConfigActivity.class));
        }
    }

    private class Bridge {
        @JavascriptInterface
        public void openSettings() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    startActivity(new Intent(MainActivity.this, ConfigActivity.class));
                }
            });
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        // 首次 onCreate 后跳过；从设置页返回时才重新拉一次车况
        if (firstResume) { firstResume = false; return; }
        if (web != null) web.reload();
    }

    @Override
    public void onBackPressed() {
        // 单页应用，直接退出，避免 WebView 历史栈导致"返回无效"
        finish();
    }

    @Override
    protected void onDestroy() {
        if (server != null) server.stop();
        if (web != null) web.destroy();
        super.onDestroy();
    }
}
