package cat.demamillor.app;

import android.net.Uri;
import com.getcapacitor.Bridge;

final class AppOrigin {

    private AppOrigin() {}

    static boolean allows(Bridge bridge, Uri origin) {
        Uri app = Uri.parse(bridge.getAppUrl());
        return "https".equalsIgnoreCase(app.getScheme())
            && "https".equalsIgnoreCase(origin.getScheme())
            && app.getHost() != null
            && app.getHost().equalsIgnoreCase(origin.getHost())
            && httpsPort(app) == httpsPort(origin);
    }

    static boolean isCurrent(Bridge bridge) {
        String url = bridge.getWebView().getUrl();
        return url != null && allows(bridge, Uri.parse(url));
    }

    private static int httpsPort(Uri uri) {
        return uri.getPort() == -1 ? 443 : uri.getPort();
    }
}
