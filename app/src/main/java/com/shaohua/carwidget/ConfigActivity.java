package com.shaohua.carwidget;

import android.app.Activity;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.widget.EditText;
import android.widget.TextView;
import android.widget.Toast;

/** 配置页：填 HA 地址与令牌，一键刷新组件，并可直接把组件加到桌面。 */
public class ConfigActivity extends Activity {

    private EditText edUrl;
    private EditText edToken;
    private TextView msg;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_config);

        edUrl = findViewById(R.id.edUrl);
        edToken = findViewById(R.id.edToken);
        msg = findViewById(R.id.msg);

        edUrl.setText(Prefs.getUrl(this));
        edToken.setText(Prefs.getToken(this));

        findViewById(R.id.btnSave).setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                String url = edUrl.getText().toString().trim().replaceAll("/+$", "");
                String token = edToken.getText().toString().trim();
                if (url.isEmpty() || token.isEmpty()) {
                    Toast.makeText(ConfigActivity.this, "请填写地址和令牌", Toast.LENGTH_SHORT).show();
                    return;
                }
                Prefs.save(ConfigActivity.this, url, token);
                Toast.makeText(ConfigActivity.this, R.string.config_saved, Toast.LENGTH_SHORT).show();
                doRefresh();
            }
        });

        findViewById(R.id.btnRefresh).setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) { doRefresh(); }
        });

        // 直接请求系统把组件固定到桌面（Android 8.0+），无需在插件列表里翻找
        findViewById(R.id.btnAddWidget).setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) { addWidget(); }
        });
    }

    private void addWidget() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            AppWidgetManager mgr = AppWidgetManager.getInstance(this);
            ComponentName cn = new ComponentName(this, CarWidgetProvider.class);
            if (mgr.isRequestPinAppWidgetSupported()) {
                mgr.requestPinAppWidget(cn, null, null);
                Toast.makeText(this, "请在弹出的确认框中点「添加」", Toast.LENGTH_LONG).show();
            } else {
                Toast.makeText(this, "请长按桌面空白处 → 添加 → 插件 → 找到「艾瑞泽8 车况」", Toast.LENGTH_LONG).show();
            }
        } else {
            Toast.makeText(this, "请长按桌面空白处 → 添加 → 桌面插件 → 找到「艾瑞泽8 车况」", Toast.LENGTH_LONG).show();
        }
    }

    private void doRefresh() {
        msg.setText("正在刷新车况…");
        new Thread(new Runnable() {
            @Override
            public void run() {
                final StatusFetcher.Result r = StatusFetcher.fetch(ConfigActivity.this);
                new Handler(Looper.getMainLooper()).post(new Runnable() {
                    @Override
                    public void run() {
                        if (r.ok) {
                            msg.setText("续航 " + r.range + "\n油量 " + r.fuel + "  里程 " + r.mileage);
                            CarWidgetProvider.refreshAll(ConfigActivity.this);
                        } else {
                            msg.setText("读取失败：" + r.error);
                        }
                    }
                });
            }
        }).start();
    }
}
