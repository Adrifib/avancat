package cat.demamillor.app;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Rep de la web la ratxa i si el registre d'avui està fet, i repinta el widget del pop. */
@CapacitorPlugin(name = "WidgetBridge")
public class WidgetBridgePlugin extends Plugin {

    @PluginMethod
    public void update(PluginCall call) {
        int streak = call.getInt("streak", 0);
        boolean doneToday = call.getBoolean("doneToday", false);
        String today = call.getString("today");
        StreakWidgetProvider.save(getContext(), streak, doneToday, today);
        call.resolve();
    }
}
