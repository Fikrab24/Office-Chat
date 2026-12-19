package com.officeconnect.chat;

import android.app.Notification;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.IBinder;

/**
 * A small foreground service. While a person is signed in it keeps the app process alive so the chat connection
 * stays open and new messages can raise a notification even when the screen is off or the app is in the background.
 */
public class KeepAliveService extends Service {
    private static final int ID = 7001;

    static void start(Context c) {
        try {
            Intent i = new Intent(c, KeepAliveService.class);
            if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i); else c.startService(i);
        } catch (Throwable ignored) { /* e.g. started while not allowed: the app still works in the foreground */ }
    }

    static void stop(Context c) {
        try { c.stopService(new Intent(c, KeepAliveService.class)); } catch (Throwable ignored) { }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        try {
            Notifier.ensureChannels(this);
            Notification.Builder b = Notifier.builder(this, Notifier.CH_SERVICE);
            b.setContentTitle("Office Connect");
            b.setContentText("Connected. Tap to open.");
            b.setOngoing(true);
            b.setShowWhen(false);
            if (Build.VERSION.SDK_INT < 26) b.setPriority(Notification.PRIORITY_MIN);
            startForeground(ID, b.build());
        } catch (Throwable t) {
            stopSelf();
        }
        return START_NOT_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
