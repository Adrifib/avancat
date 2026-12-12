package cat.demamillor.app;

import android.Manifest;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.webkit.GeolocationPermissions;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebView;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.content.ContextCompat;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebChromeClient;

final class MobileChromeClient extends BridgeWebChromeClient {

    private final Bridge bridge;
    private final ActivityResultLauncher<String> microphone;
    private final ActivityResultLauncher<String> location;
    private PermissionRequest pendingAudio;
    private boolean askingAudio;
    private boolean askingLocation;

    MobileChromeClient(Bridge bridge) {
        super(bridge);
        this.bridge = bridge;
        microphone = bridge.registerForActivityResult(new ActivityResultContracts.RequestPermission(), granted -> {
            PermissionRequest request = pendingAudio;
            pendingAudio = null;
            askingAudio = false;
            if (request != null) answerAudio(request, granted);
        });
        location = bridge.registerForActivityResult(new ActivityResultContracts.RequestPermission(), granted -> {
            askingLocation = false;
            GeolocationPermissions.Callback callback = pendingLocation;
            String origin = locationOrigin;
            pendingLocation = null;
            locationOrigin = null;
            if (callback != null) callback.invoke(origin, granted && allows(Uri.parse(origin)), false);
        });
    }

    private GeolocationPermissions.Callback pendingLocation;
    private String locationOrigin;

    @Override
    public void onPermissionRequest(PermissionRequest request) {
        String[] resources = request.getResources();
        if (resources.length != 1 || !PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resources[0])
            || !allows(request.getOrigin()) || askingAudio || askingLocation) {
            request.deny();
            return;
        }
        if (has(Manifest.permission.RECORD_AUDIO)) {
            answerAudio(request, true);
            return;
        }
        pendingAudio = request;
        askingAudio = true;
        microphone.launch(Manifest.permission.RECORD_AUDIO);
    }

    @Override
    public void onPermissionRequestCanceled(PermissionRequest request) {
        if (pendingAudio == request) pendingAudio = null;
    }

    @Override
    public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
        if (!allows(Uri.parse(origin)) || askingAudio || askingLocation) {
            callback.invoke(origin, false, false);
            return;
        }
        if (has(Manifest.permission.ACCESS_COARSE_LOCATION)) {
            callback.invoke(origin, true, false);
            return;
        }
        pendingLocation = callback;
        locationOrigin = origin;
        askingLocation = true;
        location.launch(Manifest.permission.ACCESS_COARSE_LOCATION);
    }

    @Override
    public void onGeolocationPermissionsHidePrompt() {
        pendingLocation = null;
        locationOrigin = null;
    }

    @Override
    public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
        if (AppOrigin.isCurrent(bridge)) {
            try {
                return super.onShowFileChooser(view, files -> callback.onReceiveValue(
                    AppOrigin.isCurrent(bridge) ? files : null), params);
            } catch (android.content.ActivityNotFoundException | SecurityException unavailable) {
                // El selector es podrà tornar a obrir des del mateix botó.
            }
        }
        callback.onReceiveValue(null);
        return true;
    }

    private void answerAudio(PermissionRequest request, boolean granted) {
        if (granted && allows(request.getOrigin())) {
            request.grant(new String[] { PermissionRequest.RESOURCE_AUDIO_CAPTURE });
        } else {
            request.deny();
        }
    }

    private boolean has(String permission) {
        return ContextCompat.checkSelfPermission(bridge.getContext(), permission) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean allows(Uri origin) {
        return AppOrigin.allows(bridge, origin) && AppOrigin.isCurrent(bridge);
    }
}
