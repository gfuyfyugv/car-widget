package com.shaohua.carwidget;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.widget.RemoteViews;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** 桌面小组件：后台拉车况并刷新显示。 */
public class CarWidgetProvider extends AppWidgetProvider {

    private static final ExecutorService POOL = Executors.newFixedThreadPool(2);

    @Override
    public void onUpdate(Context context, AppWidgetManager mgr, int[] ids) {
        super.onUpdate(context, mgr, ids);
        for (int id : ids) refresh(context, mgr, id);
    }

    public static void refreshAll(Context context) {
        AppWidgetManager mgr = AppWidgetManager.getInstance(context);
        ComponentName cn = new ComponentName(context, CarWidgetProvider.class);
        for (int id : mgr.getAppWidgetIds(cn)) refresh(context, mgr, id);
    }

    private static void refresh(final Context context, final AppWidgetManager mgr, final int id) {
        // 先显示占位
        RemoteViews loading = views(context);
        loading.setTextViewText(R.id.status, "刷新中");
        loading.setTextViewText(R.id.range_value, "··");
        mgr.updateAppWidget(id, loading);

        POOL.execute(new Runnable() {
            @Override
            public void run() {
                StatusFetcher.Result r = StatusFetcher.fetch(context);
                RemoteViews v = views(context);
                if (r.ok) {
                    v.setTextViewText(R.id.range_value, r.range);
                    v.setTextViewText(R.id.fuel_value, r.fuel);
                    v.setTextViewText(R.id.mileage_value, r.mileage);
                    String t = new SimpleDateFormat("HH:mm", Locale.getDefault()).format(new Date());
                    v.setTextViewText(R.id.status, t);
                } else {
                    v.setTextViewText(R.id.status, r.error);
                }
                // 点击组件 = 刷新
                Intent i = new Intent(context, CarWidgetProvider.class);
                i.setAction(AppWidgetManager.ACTION_APPWIDGET_UPDATE);
                i.putExtra(AppWidgetManager.EXTRA_APPWIDGET_IDS, new int[]{id});
                PendingIntent pi = PendingIntent.getBroadcast(context, id, i,
                        PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
                v.setOnClickPendingIntent(R.id.widget_root, pi);
                mgr.updateAppWidget(id, v);
            }
        });
    }

    private static RemoteViews views(Context c) {
        return new RemoteViews(c.getPackageName(), R.layout.widget_layout);
    }
}
