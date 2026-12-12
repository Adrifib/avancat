package cat.demamillor.app;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Bundle;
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
        for (int id : ids) manager.updateAppWidget(id, views(context, aspect(manager, id)));
    }

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] ids) {
        for (int id : ids) manager.updateAppWidget(id, views(context, aspect(manager, id)));
    }

    /** En redimensionar el widget (o girar el mòbil) es torna a dibuixar amb la nova proporció. */
    @Override
    public void onAppWidgetOptionsChanged(Context context, AppWidgetManager manager, int id, Bundle options) {
        manager.updateAppWidget(id, views(context, aspect(manager, id)));
    }

    /** Proporció (amplada/alçada) real del widget al mòbil, en vertical. */
    private static float aspect(AppWidgetManager manager, int id) {
        Bundle options = manager.getAppWidgetOptions(id);
        int width = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 0);
        int height = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 0);
        if (width <= 0 || height <= 0) return DEFAULT_ASPECT;
        return Math.max(0.8f, Math.min(4f, width / (float) height));
    }

    private static LocalDate parse(String value) {
        if (value == null || value.isEmpty()) return null;
        try {
            return LocalDate.parse(value);
        } catch (DateTimeParseException e) {
            return null;
        }
    }

    // Per a cada foto, en fraccions de la imatge: centre de la flama + ratxa (x, y), mida del número
    // el punt que s'ha de mantenir visible quan el widget té una altra proporció i cal retallar (x, y)
    // i l'amplada màxima del grup flama + número (fracció de l'amplada del widget).
    private static final float[] NORMAL = {0.775f, 0.40f, 0.30f, 0.50f, 0.40f, 0.44f};
    private static final float[] HAPPY = {0.50f, 0.745f, 0.24f, 0.50f, 0.58f, 0.60f};
    private static final float[] SAD = {0.25f, 0.46f, 0.30f, 0.47f, 0.50f, 0.44f};
    private static final float DEFAULT_ASPECT = 1.85f;
    private static final int WIDTH = 960;

    private static RemoteViews views(Context context, float aspect) {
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
        views.setImageViewBitmap(R.id.pop_root, compose(context, photo, place, stroke, text, aspect));
        views.setContentDescription(R.id.pop_root, description);
        Intent open = new Intent(context, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pending = PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        views.setOnClickPendingIntent(R.id.pop_root, pending);
        return views;
    }

    /**
     * Foto de fons de l'estat retallada a la proporció del widget (sense deformar, mantenint el pop),
     * amb cantonades arrodonides i la flama + la ratxa pintades a sobre.
     */
    private static Bitmap compose(Context context, int photo, float[] place, int stroke, String text, float aspect) {
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inScaled = false;
        Bitmap source = BitmapFactory.decodeResource(context.getResources(), photo, options);
        float sw = source.getWidth(), sh = source.getHeight();

        // Retall: tota l'amplada o tota l'alçada de la foto, centrat al punt d'interès.
        float cropW = sw, cropH = sh, cropX = 0, cropY = 0;
        if (aspect > sw / sh) {
            cropH = sw / aspect;
            cropY = clamp(place[4] * sh - cropH / 2f, 0, sh - cropH);
        } else {
            cropW = sh * aspect;
            cropX = clamp(place[3] * sw - cropW / 2f, 0, sw - cropW);
        }
        int width = WIDTH, height = Math.round(WIDTH / aspect);
        float k = width / cropW;

        Bitmap out = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(out);
        Path round = new Path();
        float radius = Math.min(width, height) * 0.12f;
        round.addRoundRect(new RectF(0, 0, width, height), radius, radius, Path.Direction.CW);
        canvas.clipPath(round);
        Rect src = new Rect(Math.round(cropX), Math.round(cropY), Math.round(cropX + cropW), Math.round(cropY + cropH));
        canvas.drawBitmap(source, src, new RectF(0, 0, width, height), new Paint(Paint.FILTER_BITMAP_FLAG | Paint.ANTI_ALIAS_FLAG));
        source.recycle();

        Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
        fill.setTypeface(Typeface.create("sans-serif-black", Typeface.BOLD));
        fill.setColor(Color.WHITE);
        // Mida del número relativa a la foto, però que sempre càpiga dins del widget.
        float size = Math.min(place[2] * sh * k, height * 0.42f);
        fill.setTextSize(size);
        float textWidth = fill.measureText(text);
        float groupWidth = size * 0.95f * 40f / 54f + size * 0.1f + textWidth;
        if (groupWidth > width * place[5]) {
            size *= width * place[5] / groupWidth;
            fill.setTextSize(size);
            textWidth = fill.measureText(text);
        }
        Rect bounds = new Rect();
        fill.getTextBounds(text, 0, text.length(), bounds);

        float flameHeight = size * 0.95f, flameWidth = flameHeight * 40f / 54f, gap = size * 0.1f;
        float total = flameWidth + gap + textWidth;
        // Posició a la foto passada al retall; si queda tallada, s'entra cap a dins.
        float margin = Math.min(width, height) * 0.08f;
        float centerX = clamp((place[0] * sw - cropX) * k, margin + total / 2f, width - margin - total / 2f);
        float centerY = clamp((place[1] * sh - cropY) * k, margin + flameHeight / 2f, height - margin - flameHeight / 2f);
        float left = centerX - total / 2f;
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

    private static float clamp(float value, float min, float max) {
        return max < min ? (min + max) / 2f : Math.max(min, Math.min(max, value));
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
