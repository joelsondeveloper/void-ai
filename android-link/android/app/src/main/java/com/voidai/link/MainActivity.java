package com.voidai.link;

import android.content.Intent;
import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // The native Void Link (VoidLinkPlugin.kt): pairing, pause, permissions and the queue.
        registerPlugin(VoidLinkPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        openVoid(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        openVoid(intent);
    }

    /** The "Abrir o VOID" shortcut of the icon comes here, the app's only open door; the VOID's screen is not exported. */
    private void openVoid(Intent intent) {
        if (intent != null && OPEN_VOID.equals(intent.getAction())) startActivity(new Intent(this, VoidActivity.class));
    }

    static final String OPEN_VOID = "com.voidai.link.OPEN_VOID";
}
