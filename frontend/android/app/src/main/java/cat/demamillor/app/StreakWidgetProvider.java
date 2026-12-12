package cat.demamillor.app;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.Typeface;
import android.widget.RemoteViews;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;

/**
 * Widget de la pantalla d'inici: el pop granat amb la ratxa de registres.
 *  - ratxa > 0 i registre d'avui pendent → pop normal (ratxa a la dreta)
 *  - registre d'avui fet → pop feliç (ratxa al mig, davant del cos)
 *  - ratxa 0 → pop blavós i trist (ratxa a l'esquerra)
 * El fons és la il·lustració de cada estat; la flama i el número es pinten a sobre en temps real.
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

    // On va la flama + la ratxa dins de cada foto: centre (x, y) i mida del número, en fraccions.
    private static final float[] NORMAL = {0.775f, 0.40f, 0.30f};
    private static final float[] HAPPY = {0.50f, 0.745f, 0.24f};
    private static final float[] SAD = {0.25f, 0.46f, 0.30f};
    private static final int WIDTH = 960;

    private static RemoteViews views(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        boolean known = prefs.getBoolean("known", false);
        int streak = prefs.getInt("streak", 0);
        LocalDate lastDone = parse(prefs.getString("lastDone", ""));
        LocalDate today = LocalDate.now();

        int photo;
        float[] place;
        int stroke;
        String text;
        String description;
        if (!known) {
            // Encara no s'ha obert l'app: el pop convida a entrar.
            photo = R.drawable.pop_normal; place = NORMAL; stroke = 0xFF24466D;
            text = "?";
            description = context.getString(R.string.widget_open_app);
        } else if (today.equals(lastDone)) {
            photo = R.drawable.pop_happy; place = HAPPY; stroke = 0xFF4F1020;
            text = String.valueOf(streak);
            description = context.getString(R.string.widget_happy, streak);
        } else if (streak > 0 && today.minusDays(1).equals(lastDone)) {
            photo = R.drawable.pop_normal; place = NORMAL; stroke = 0xFF24466D;
            text = String.valueOf(streak);
            description = context.getString(R.string.widget_normal, streak);
        } else {
            photo = R.drawable.pop_sad; place = SAD; stroke = 0xFF427CB5;
            text = "0";
            description = context.getString(R.string.widget_sad);
        }

        RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_pop);
        views.setImageViewBitmap(R.id.pop_root, compose(context, photo, place, stroke, text));
        views.setContentDescription(R.id.pop_root, description);
        Intent open = new Intent(context, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pending = PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        views.setOnClickPendingIntent(R.id.pop_root, pending);
        return views;
    }

    /** Foto de fons de l'estat amb la flama i la ratxa pintades a sobre (blanc amb vora del color de l'estat). */
    private static Bitmap compose(Context context, int photo, float[] place, int stroke, String text) {
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inScaled = false;
        Bitmap source = BitmapFactory.decodeResource(context.getResources(), photo, options);
        int height = Math.round(source.getHeight() * (WIDTH / (float) source.getWidth()));
        Bitmap out = Bitmap.createBitmap(WIDTH, height, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(out);
        canvas.drawBitmap(source, null, new RectF(0, 0, WIDTH, height), new Paint(Paint.FILTER_BITMAP_FLAG | Paint.ANTI_ALIAS_FLAG));
        source.recycle();

        float size = place[2] * height;
        Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
        fill.setTypeface(Typeface.create("sans-serif-black", Typeface.BOLD));
        fill.setTextSize(size);
        fill.setColor(Color.WHITE);
        Rect bounds = new Rect();
        fill.getTextBounds(text, 0, text.length(), bounds);
        float textWidth = fill.measureText(text);

        float flameHeight = size * 0.95f, flameWidth = flameHeight * 40f / 54f, gap = size * 0.1f;
        float left = place[0] * WIDTH - (flameWidth + gap + textWidth) / 2f;
        float centerY = place[1] * height;
        Path flame = flame();
        Matrix matrix = new Matrix();
        matrix.setScale(flameHeight / 54f, flameHeight / 54f);
        matrix.postTranslate(left, centerY - flameHeight / 2f);
        flame.transform(matrix);
        float textX = left + flameWidth + gap;
        float baseline = centerY - (bounds.top + bounds.bottom) / 2f;

        Paint outline = new Paint(fill);
        outline.setStyle(Paint.Style.STROKE);
        outline.setStrokeJoin(Paint.Join.ROUND);
        outline.setStrokeWidth(Math.max(6f, size * 0.15f));
        outline.setColor(stroke);
        outline.setShadowLayer(size * 0.05f, 0, size * 0.03f, 0x590B1F3A);
        canvas.drawPath(flame, outline);
        canvas.drawText(text, textX, baseline, outline);
        canvas.drawPath(flame, fill);
        canvas.drawText(text, textX, baseline, fill);
        return out;
    }

    /** Flama en forma de gota (caixa 40×54), la mateixa que a la web. */
    private static Path flame() {
        Path path = new Path();
        path.moveTo(20, 0);
        path.cubicTo(23, 13, 38, 20, 38, 36);
        path.cubicTo(38, 47, 30, 54, 20, 54);
        path.cubicTo(9, 54, 2, 47, 2, 36);
        path.cubicTo(2, 28, 7, 22, 12, 18);
        path.cubicTo(11, 28, 15, 33, 21, 34);
        path.cubicTo(15, 24, 16, 11, 20, 0);
        path.close();
        return path;
    }
}
