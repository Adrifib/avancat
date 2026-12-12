package cat.demamillor.app;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.widget.RemoteViews;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;

/**
 * Widget de la pantalla d'inici: el pop granat amb la ratxa de registres.
 *  - ratxa > 0 i registre d'avui pendent → pop normal (ratxa a la dreta)
 *  - registre d'avui fet → pop feliç (ratxa al mig, davant del cos)
 *  - ratxa 0 → pop blavós i trist (ratxa a l'esquerra)
 * L'app hi envia les dades (WidgetBridgePlugin); el widget recalcula l'estat quan canvia el dia.
 */
public class StreakWidgetProvider extends AppWidgetProvider {

    private static final String PREFS = "pop_widget";

    /** Desa l'últim dia amb registre complet i la ratxa, i repinta tots els widgets. */
    static void save(Context context, int streak, boolean doneToday, String today) {
        LocalDate day = parse(today);
        if (day == null) day = LocalDate.now();
        String lastDone = doneToday ? day.toString() : streak > 0 ? day.minusDays(1).toString() : "";
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putBoolean("known", true)
            .putInt("streak", streak)
            .putString("lastDone", lastDone)
            .apply();
        refresh(context);
    }

    static void refresh(Context context) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        int[] ids = manager.getAppWidgetIds(new ComponentName(context, StreakWidgetProvider.class));
        for (int id : ids) manager.updateAppWidget(id, views(context));
    }

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] ids) {
        for (int id : ids) manager.updateAppWidget(id, views(context));
    }

    private static LocalDate parse(String value) {
        if (value == null || value.isEmpty()) return null;
        try {
            return LocalDate.parse(value);
        } catch (DateTimeParseException e) {
            return null;
        }
    }

    private static RemoteViews views(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        boolean known = prefs.getBoolean("known", false);
        int streak = prefs.getInt("streak", 0);
        LocalDate lastDone = parse(prefs.getString("lastDone", ""));
        LocalDate today = LocalDate.now();

        int layout;
        String text;
        String description;
        if (!known) {
            // Encara no s'ha obert l'app: el pop convida a entrar.
            layout = R.layout.widget_pop_normal;
            text = "?";
            description = context.getString(R.string.widget_open_app);
        } else if (today.equals(lastDone)) {
            layout = R.layout.widget_pop_happy;
            text = String.valueOf(streak);
            description = context.getString(R.string.widget_happy, streak);
        } else if (streak > 0 && today.minusDays(1).equals(lastDone)) {
            layout = R.layout.widget_pop_normal;
            text = String.valueOf(streak);
            description = context.getString(R.string.widget_normal, streak);
        } else {
            layout = R.layout.widget_pop_sad;
            text = "0";
            description = context.getString(R.string.widget_sad);
        }

        RemoteViews views = new RemoteViews(context.getPackageName(), layout);
        views.setTextViewText(R.id.pop_streak, text);
        views.setContentDescription(R.id.pop_root, description);
        Intent open = new Intent(context, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pending = PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        views.setOnClickPendingIntent(R.id.pop_root, pending);
        return views;
    }
}
