package com.officeconnect.chat;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

/** Creates the notification channels and shows message notifications. */
final class Notifier {
    static final String CH_MESSAGES = "messages";
    static final String CH_URGENT = "urgent";
    static final String CH_SERVICE = "service";

    private Notifier() {}

    static void ensureChannels(Context c) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        NotificationChannel m = new NotificationChannel(CH_MESSAGES, "Messages", NotificationManager.IMPORTANCE_HIGH);
        m.setDescription("New chat messages and help desk replies");
        m.enableVibration(true);
        NotificationChannel u = new NotificationChannel(CH_URGENT, "Urgent messages", NotificationManager.IMPORTANCE_HIGH);
        u.setDescription("Messages that need an immediate response");
        u.enableVibration(true);
        u.setVibrationPattern(new long[] {0, 400, 200, 400, 200, 600});
        NotificationChannel s = new NotificationChannel(CH_SERVICE, "Connection status", NotificationManager.IMPORTANCE_LOW);
        s.setDescription("Shows that Office Connect is connected in the background");
        s.setShowBadge(false);
        nm.createNotificationChannel(m);
        nm.createNotificationChannel(u);
        nm.createNotificationChannel(s);
    }

    static PendingIntent openApp(Context c) {
        Intent i = new Intent(c, MainActivity.class);
        i.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
        return PendingIntent.getActivity(c, 0, i, flags);
    }

    static Notification.Builder builder(Context c, String channel) {
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(c, channel) : new Notification.Builder(c);
        b.setSmallIcon(R.drawable.ic_notify);
        b.setContentIntent(openApp(c));
        return b;
    }

    @SuppressWarnings("deprecation")
    static void show(Context c, String title, String body, boolean urgent, String tag) {
        try {
            ensureChannels(c);
            Notification.Builder b = builder(c, urgent ? CH_URGENT : CH_MESSAGES);
            b.setContentTitle(title == null || title.length() == 0 ? "Office Connect" : title);
            b.setContentText(body);
            b.setStyle(new Notification.BigTextStyle().bigText(body));
            b.setAutoCancel(true);
            b.setCategory(Notification.CATEGORY_MESSAGE);
            b.setWhen(System.currentTimeMillis());
            if (Build.VERSION.SDK_INT < 26) {
                b.setPriority(urgent ? Notification.PRIORITY_MAX : Notification.PRIORITY_HIGH);
                b.setDefaults(Notification.DEFAULT_ALL);
            }
            NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
            int id = (tag == null || tag.length() == 0) ? (int) (System.currentTimeMillis() & 0x7fffffff) : (tag.hashCode() & 0x7fffffff) | 0x100;
            nm.notify(id, b.build());
        } catch (Throwable ignored) {
            // a notification problem must never crash the app
        }
    }
}
