package cat.demamillor.app;

import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void load() {
        config = com.getcapacitor.CapConfig.loadDefault(this);
        new MobileActions(this, config.getServerUrl()).install(findViewById(com.getcapacitor.android.R.id.webview));
        super.load();
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Pont amb el widget del pop de la pantalla d'inici.
        registerPlugin(WidgetBridgePlugin.class);
        registerPlugin(ReportFilesPlugin.class);
        super.onCreate(savedInstanceState);
        getBridge().getWebView().setWebChromeClient(new MobileChromeClient(getBridge()));
        EdgeToEdge.enable(this);
        // Enrere recorre l'historial de la web (tanca fulls i torna a Avui); només surt si ja no en queda.
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView webView = getBridge() == null ? null : getBridge().getWebView();
                if (webView != null && webView.canGoBack()) webView.goBack();
                else moveTaskToBack(true);
            }
        });
    }

    @Override
    public void onResume() {
        super.onResume();
        // Si ha canviat el dia, el pop canvia d'estat encara que no s'hagi desat res.
        StreakWidgetProvider.refresh(this);
    }
}
