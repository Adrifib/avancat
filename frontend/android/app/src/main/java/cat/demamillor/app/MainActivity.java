package cat.demamillor.app;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Pont amb el widget del pop de la pantalla d'inici.
        registerPlugin(WidgetBridgePlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }

    @Override
    public void onResume() {
        super.onResume();
        // Si ha canviat el dia, el pop canvia d'estat encara que no s'hagi desat res.
        StreakWidgetProvider.refresh(this);
    }
}
