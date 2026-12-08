package com.shaohua.carwidget;

import android.content.Context;
import android.content.SharedPreferences;

/** 本地配置存储：HA 地址与令牌只存本机。 */
public final class Prefs {
    private static final String NAME = "carwidget";
    public static final String KEY_URL = "ha_url";
    public static final String KEY_TOKEN = "ha_token";

    private Prefs() {}

    private static SharedPreferences sp(Context c) {
        return c.getSharedPreferences(NAME, Context.MODE_PRIVATE);
    }

    public static String getUrl(Context c) {
        return sp(c).getString(KEY_URL, "");
    }

    public static String getToken(Context c) {
        return sp(c).getString(KEY_TOKEN, "");
    }

    public static void save(Context c, String url, String token) {
        sp(c).edit().putString(KEY_URL, url).putString(KEY_TOKEN, token).apply();
    }
}
