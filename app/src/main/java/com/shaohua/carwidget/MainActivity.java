package com.shaohua.carwidget;

import android.app.Activity;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

/** 唯一主界面：全屏 WebView 车控主页，本地代理负责连 HA。 */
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
            // 端口异常也不跳配置页，显示错误文字，主页位置不变
            TextView err = new TextView(this);
            err.setText("本地服务启动失败，请重启 App\n" + e.getMessage());
            err.setTextColor(0xFF86868B);
            err.setTextSize(16);
            err.setPadding(48, 160, 48, 48);
            setContentView(err);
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

        web.setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN);

        web.loadUrl("http://127.0.0.1:" + server.getPort() + "/index.html?app=1");
        // 注意：这里绝不跳转任何配置页，打开 App 永远是车控主页
    }

    private class Bridge {

        /** 供网页设置弹层回填当前 HA 地址与令牌（只在本机 WebView 内传递）。 */
        @JavascriptInterface
        public String getConfig() {
            try {
                JSONObject o = new JSONObject();
                o.put("url", Prefs.getUrl(MainActivity.this));
                o.put("token", Prefs.getToken(MainActivity.this));
                return o.toString();
            } catch (Exception e) {
                return "{}";
            }
        }

        /** 网页设置里点保存时，把地址与令牌写回原生，并刷新桌面小组件。 */
        @JavascriptInterface
        public void saveConfig(final String url, final String token) {
            final String u = url == null ? "" : url.trim();
            final String t = token == null ? "" : token.trim();
            Prefs.save(MainActivity.this, u, t);
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    Toast.makeText(MainActivity.this, "配置已保存", Toast.LENGTH_SHORT).show();
                }
            });
            new Thread(new Runnable() {
                @Override
                public void run() {
                    CarWidgetProvider.refreshAll(MainActivity.this);
                }
            }).start();
        }

        /** 网页设置里点「添加到桌面」，直接请求系统固定小组件。 */
        @JavascriptInterface
        public void addWidget() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        AppWidgetManager mgr = AppWidgetManager.getInstance(MainActivity.this);
                        ComponentName cn = new ComponentName(MainActivity.this, CarWidgetProvider.class);
                        if (mgr.isRequestPinAppWidgetSupported()) {
                            mgr.requestPinAppWidget(cn, null, null);
                            Toast.makeText(MainActivity.this, "请在弹出的确认框点「添加」", Toast.LENGTH_LONG).show();
                            return;
                        }
                    }
                    Toast.makeText(MainActivity.this,
                            "长按桌面空白处 → 添加 → 桌面插件 → 找「艾瑞泽8 · 车况」",
                            Toast.LENGTH_LONG).show();
                }
            });
        }

        /** 兼容旧版页面调用；设置已改为网页弹层，这里留空实现。 */
        @JavascriptInterface
        public void openSettings() { }
    }

    @Override
    protected void onResume() {
        super.onResume();
        // 首次 onCreate 后跳过；从后台返回时重新拉一次车况
        if (firstResume) { firstResume = false; return; }
        if (web != null) web.reload();
    }

    @Override
    public void onBackPressed() {
        finish();
    }

    @Override
    protected void onDestroy() {
        if (server != null) server.stop();
        if (web != null) web.destroy();
        super.onDestroy();
    }
}
