package com.voidai.link;

import android.content.Intent;
import android.os.Bundle;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // The native Void Link (VoidLinkPlugin.kt): pairing, pause, permissions and the queue.
        registerPlugin(VoidLinkPlugin.class);
        // Every WebView of the app shares one page process: when it dies, Android kills the whole app unless each of them
        // answers. This screen just starts over.
        bridgeBuilder.addWebViewListener(new WebViewListener() {
            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                if (!isFinishing() && !isDestroyed()) recreate();
                return true;
            }
        });
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        BubbleService.Companion.back(this);
        // Only when really opened: a screen that starts over must not open the VOID again.
        if (savedInstanceState == null) openVoid(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        BubbleService.Companion.back(this);
        openVoid(intent);
    }

    /**
     * The "Abrir o VOID" shortcut of the icon comes here, the app's only open door; the VOID's screen is not exported.
     * The icon itself does the same with "Abrir direto no VOID" on; going back from the VOID shows this screen.
     */
    private void openVoid(Intent intent) {
        if (intent == null) return;
        LinkState state = new LinkState(this);
        boolean icon = Intent.ACTION_MAIN.equals(intent.getAction()) && state.getDirect() && state.getPaired();
        if (icon || OPEN_VOID.equals(intent.getAction())) startActivity(new Intent(this, VoidActivity.class));
    }

    /** The settings may have just given "Exibir sobre outros apps". */
    @Override
    public void onResume() {
        super.onResume();
        BubbleService.Companion.sync(this);
    }

    static final String OPEN_VOID = "com.voidai.link.OPEN_VOID";
}
