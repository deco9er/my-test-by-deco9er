package net.local.physicstrainer;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import java.io.File;
import java.io.FileNotFoundException;

public final class UpdateApkProvider extends ContentProvider {
    static final String APK = "MyTest-by-deco9er.apk";
    static final String PATH = "/" + APK;

    @Override public boolean onCreate() { return true; }

    @Override public String getType(Uri uri) {
        return "application/vnd.android.package-archive";
    }

    private File file(Uri uri) throws FileNotFoundException {
        if (!PATH.equals(uri.getPath()) || getContext() == null) throw new FileNotFoundException();
        return new File(getContext().getCacheDir(), APK);
    }

    @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        if (!"r".equals(mode)) throw new FileNotFoundException();
        return ParcelFileDescriptor.open(file(uri), ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override public Cursor query(Uri uri, String[] projection, String selection,
            String[] selectionArgs, String sortOrder) {
        String[] columns = projection != null ? projection :
                new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE};
        MatrixCursor cursor = new MatrixCursor(columns);
        try {
            File apk = file(uri);
            if (apk.isFile()) {
                MatrixCursor.RowBuilder row = cursor.newRow();
                for (String column : columns) {
                    if (OpenableColumns.DISPLAY_NAME.equals(column)) row.add(APK);
                    else if (OpenableColumns.SIZE.equals(column)) row.add(apk.length());
                    else row.add(null);
                }
            }
        } catch (FileNotFoundException ignored) {}
        return cursor;
    }

    @Override public Uri insert(Uri uri, ContentValues values) {
        throw new UnsupportedOperationException();
    }

    @Override public int delete(Uri uri, String selection, String[] selectionArgs) {
        throw new UnsupportedOperationException();
    }

    @Override public int update(Uri uri, ContentValues values, String selection, String[] selectionArgs) {
        throw new UnsupportedOperationException();
    }
}
