-- Android Void Link (docs/research/android-link.md): the Firebase token its app reports, used only to send the
-- content-free wake signal. Never logged; cleared on revocation and when FCM says it is dead.
ALTER TABLE desktop_devices ADD COLUMN IF NOT EXISTS fcm_token TEXT;
