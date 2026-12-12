package cat.demamillor.app;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.speech.RecognizerIntent;
import android.webkit.WebView;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.util.ArrayList;
import java.util.Collections;

/** Dictat del sistema, restringit al document principal de la web configurada. */
final class MobileActions {
    private final String origin;
    private WebView page;
    private final ActivityResultLauncher<Intent> speech;
    private JavaScriptReplyProxy dictation;

    MobileActions(MainActivity activity, String server) {
        origin = server == null ? null : originOf(Uri.parse(server));
        speech = activity.registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), result -> {
            JavaScriptReplyProxy reply = dictation;
            dictation = null;
            if (reply == null || !trustedPage()) return;
            Intent data = result.getData();
            ArrayList<String> words = data == null ? null : data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
            if (result.getResultCode() != Activity.RESULT_OK || words == null || words.isEmpty()) reply.postMessage("");
            else reply.postMessage(words.get(0));
        });
    }

    private static String originOf(Uri url) {
        if (!"https".equals(url.getScheme()) || url.getHost() == null || url.getUserInfo() != null) return null;
        int port = url.getPort();
        return "https://" + url.getHost() + (port == -1 || port == 443 ? "" : ":" + port);
    }

    boolean trustedPage() {
        String current = page.getUrl();
        return origin != null && current != null && origin.equals(originOf(Uri.parse(current)));
    }

    boolean trusted(Uri from) { return trustedPage() && origin.equals(originOf(from)); }

    void install(WebView view) {
        page = view;
        if (origin == null || !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return;
        WebViewCompat.addWebMessageListener(view, "DemaSpeech", Collections.singleton(origin),
            (web, message, from, main, reply) -> {
                String lang = message.getData();
                if (!main || !trusted(from) || dictation != null || !("ca-ES".equals(lang) || "es-ES".equals(lang))) {
                    reply.postMessage("");
                    return;
                }
                dictation = reply;
                try {
                    speech.launch(new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                        .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                        .putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang)
                        .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1));
                } catch (RuntimeException unavailable) {
                    dictation = null;
                    reply.postMessage("");
                }
            });
    }
}
