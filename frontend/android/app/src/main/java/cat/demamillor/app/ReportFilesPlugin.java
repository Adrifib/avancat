package cat.demamillor.app;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;

@CapacitorPlugin(name = "ReportFiles")
public class ReportFilesPlugin extends Plugin {

    private static final String PDF_TYPE = "application/pdf";
    private static final int MAX_BASE64_LENGTH = 24 * 1024 * 1024;
    private boolean saving;

    // El PDF no ha d’anar al Bundle d’Android ni persistir després de tancar el procés.
    @Override
    protected android.os.Bundle saveInstanceState() { return null; }

    @PluginMethod
    public void present(PluginCall call) {
        String name = call.getString("name", "");
        String action = call.getString("action", "");
        if (!name.matches("informe-(setmanal|brot|episodi)-[0-9]{4}-[0-9]{2}-[0-9]{2}\\.pdf")
            || !(action.equals("save") || action.equals("open"))) {
            call.reject("El nom o l’acció de l’informe no és vàlid.");
            return;
        }

        final byte[] pdf;
        try {
            String data = call.getString("data", "");
            if (data.length() > MAX_BASE64_LENGTH) throw new IllegalArgumentException();
            pdf = Base64.decode(data, Base64.NO_WRAP);
            if (pdf.length < 5 || pdf[0] != '%' || pdf[1] != 'P' || pdf[2] != 'D' || pdf[3] != 'F' || pdf[4] != '-') {
                throw new IllegalArgumentException();
            }
        } catch (IllegalArgumentException error) {
            call.reject("El fitxer de l’informe és massa gran o no és un PDF vàlid.", "INVALID_PDF");
            return;
        }

        getBridge().executeOnMainThread(() -> {
            if (!AppOrigin.isCurrent(getBridge())) {
                call.reject("Aquesta pàgina no pot obrir informes.");
            } else if (action.equals("save")) {
                save(call, name);
            } else {
                getBridge().execute(() -> open(call, pdf));
            }
        });
    }

    private void save(PluginCall call, String name) {
        if (saving) {
            call.reject("Ja s’està desant un informe.");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType(PDF_TYPE)
            .putExtra(Intent.EXTRA_TITLE, name);
        try {
            saving = true;
            startActivityForResult(call, intent, "documentSelected");
        } catch (ActivityNotFoundException | SecurityException error) {
            saving = false;
            call.reject("No s’ha trobat cap gestor de fitxers per desar l’informe.", "NO_FILE_MANAGER");
        }
    }

    @ActivityCallback
    private void documentSelected(PluginCall call, ActivityResult result) {
        saving = false;
        if (call == null) return;
        Intent selection = result.getData();
        Uri destination = selection == null ? null : selection.getData();
        if (result.getResultCode() != Activity.RESULT_OK || destination == null) {
            finish(call, "cancelled");
            return;
        }
        if (!AppOrigin.isCurrent(getBridge()) || !"content".equals(destination.getScheme())) {
            call.reject("Destinació no disponible.");
            return;
        }
        getBridge().execute(() -> {
            try (OutputStream output = getContext().getContentResolver().openOutputStream(destination, "w")) {
                if (output == null) throw new IOException();
                output.write(Base64.decode(call.getString("data", ""), Base64.NO_WRAP));
            } catch (IOException | RuntimeException error) {
                call.reject("No s’ha pogut escriure el PDF. Tria una altra carpeta i torna-ho a provar.", "WRITE_FAILED");
                return;
            }
            finish(call, "saved");
        });
    }

    // Només les previsualitzacions temporals. Els documents desats pertanyen a la persona.
    private void clearPreviews() {
        File[] files = new File(getContext().getCacheDir(), "report-previews").listFiles();
        if (files == null) return;
        for (File file : files) {
            if (!file.isFile() || !file.getName().endsWith(".pdf")) continue;
            try {
                Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
                getContext().revokeUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
            } catch (IllegalArgumentException | SecurityException ignored) {
                // Un canvi de proveïdor no ha d'impedir esborrar la còpia privada.
            }
            file.delete();
        }
    }

    @Override
    protected void handleOnResume() {
        // També neteja fitxers orfes si Android va tancar el procés durant la lectura.
        getBridge().execute(this::clearPreviews);
    }

    private void open(PluginCall call, byte[] pdf) {
        File directory = new File(getContext().getCacheDir(), "report-previews");
        File file = new File(directory, java.util.UUID.randomUUID() + ".pdf");
        try {
            if (!directory.isDirectory() && !directory.mkdirs()) throw new IOException();
            try (FileOutputStream stream = new FileOutputStream(file)) {
                stream.write(pdf);
            }
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
            Intent intent = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, PDF_TYPE)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            getBridge().executeOnMainThread(() -> {
                try {
                    if (!AppOrigin.isCurrent(getBridge())) {
                        file.delete();
                        call.reject("Aquesta pàgina no pot obrir informes.");
                        return;
                    }
                    getActivity().startActivity(intent);
                    finish(call, "opened");
                } catch (ActivityNotFoundException | SecurityException error) {
                    file.delete();
                    call.reject("No hi ha cap aplicació per obrir PDF. Pots desar l’informe.", "NO_PDF_VIEWER");
                }
            });
        } catch (IOException | IllegalArgumentException error) {
            file.delete();
            call.reject("No s’ha pogut preparar el PDF per obrir-lo.", "OPEN_FAILED");
        }
    }

    private void finish(PluginCall call, String status) {
        JSObject result = new JSObject();
        result.put("status", status);
        call.resolve(result);
    }
}
