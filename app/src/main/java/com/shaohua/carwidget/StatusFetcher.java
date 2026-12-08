package com.shaohua.carwidget;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Locale;

/** 从 Home Assistant REST API 读取车况实体。 */
public final class StatusFetcher {

    public static final class Result {
        public String range = "--";
        public String fuel = "--";
        public String mileage = "--";
        public boolean ok = false;
        public String error = "";
    }

    // 关键词匹配：兼容中文 friendly_name 与拼音 entity_id
    private static final String[] RANGE_KEYS = {"剩余续航", "续航", "xu_hang", "range"};
    private static final String[] FUEL_KEYS = {"剩余油量", "油量", "you_liang", "fuel"};
    private static final String[] MILEAGE_KEYS = {"总里程", "里程", "li_cheng", "mileage", "odometer"};

    private StatusFetcher() {}

    public static Result fetch(Context c) {
        Result r = new Result();
        String base = Prefs.getUrl(c).trim().replaceAll("/+$", "");
        String token = Prefs.getToken(c).trim();
        if (base.isEmpty() || token.isEmpty()) {
            r.error = "未配置";
            return r;
        }
        HttpURLConnection conn = null;
        try {
            URL u = new URL(base + "/api/states");
            conn = (HttpURLConnection) u.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(12000);
            conn.setReadTimeout(12000);
            conn.setRequestProperty("Authorization", "Bearer " + token);
            conn.setRequestProperty("Accept", "application/json");
            int code = conn.getResponseCode();
            if (code == 401) { r.error = "令牌失效"; return r; }
            if (code != 200) { r.error = "HTTP " + code; return r; }

            StringBuilder sb = new StringBuilder();
            BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8));
            String line;
            while ((line = br.readLine()) != null) sb.append(line);
            br.close();

            JSONArray states = new JSONArray(sb.toString());
            for (int i = 0; i < states.length(); i++) {
                JSONObject o = states.getJSONObject(i);
                String eid = o.optString("entity_id", "");
                String state = o.optString("state", "");
                JSONObject attrs = o.optJSONObject("attributes");
                String name = attrs != null ? attrs.optString("friendly_name", "") : "";
                String unit = attrs != null ? attrs.optString("unit_of_measurement", "") : "";
                String hay = (name + " " + eid).toLowerCase(Locale.ROOT);
                if ("unknown".equalsIgnoreCase(state) || "unavailable".equalsIgnoreCase(state)) continue;

                if ("--".equals(r.range) && matches(hay, RANGE_KEYS)) {
                    r.range = formatNumber(state) + (unit.isEmpty() ? "" : " " + unit);
                } else if ("--".equals(r.fuel) && matches(hay, FUEL_KEYS)) {
                    r.fuel = formatNumber(state) + (unit.isEmpty() ? "%" : " " + unit);
                } else if ("--".equals(r.mileage) && matches(hay, MILEAGE_KEYS)) {
                    r.mileage = formatNumber(state) + (unit.isEmpty() ? "" : " " + unit);
                }
            }
            r.ok = true;
        } catch (Exception e) {
            r.error = e.getMessage() != null && e.getMessage().length() < 30 ? e.getMessage() : "连接失败";
        } finally {
            if (conn != null) conn.disconnect();
        }
        return r;
    }

    private static boolean matches(String hay, String[] keys) {
        for (String k : keys) if (hay.contains(k.toLowerCase(Locale.ROOT))) return true;
        return false;
    }

    private static String formatNumber(String s) {
        try {
            double d = Double.parseDouble(s);
            if (d == Math.rint(d)) return String.valueOf((long) d);
            return String.format(Locale.ROOT, "%.1f", d);
        } catch (Exception e) {
            return s;
        }
    }
}
