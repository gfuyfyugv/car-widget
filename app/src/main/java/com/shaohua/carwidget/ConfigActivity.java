package com.shaohua.carwidget;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;

/**
 * 兼容入口：旧版桌面图标 / 最近任务里可能还缓存着这个页面。
 * 这里不再显示任何表单，直接把用户送回车控主页，避免"打开 App 是配置页"。
 */
public class ConfigActivity extends Activity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Intent go = new Intent(this, MainActivity.class);
        go.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        startActivity(go);
        finish();
    }
}
