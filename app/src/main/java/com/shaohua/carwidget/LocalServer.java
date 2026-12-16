package com.shaohua.carwidget;

import android.content.Context;
import android.content.res.AssetManager;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 本地 HTTP 服务：给 WebView 提供车控面板静态页面，并把 /api/ 请求转发到真实 HA，
 * 在转发时注入长期访问令牌。令牌只留在原生层，不下发到 WebView。
 */
public final class LocalServer implements Runnable {

    private final Context ctx;
    private final ServerSocket serverSocket;
    private final ExecutorService pool = Executors.newFixedThreadPool(4);
    private volatile boolean running = true;

    public LocalServer(Context c) throws IOException {
        ctx = c.getApplicationContext();
        // 只监听回环地址，端口由系统分配，外部无法访问
        serverSocket = new ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"));
        Thread t = new Thread(this, "CarPanelLocalServer");
        t.setDaemon(true);
        t.start();
    }

    public int getPort() { return serverSocket.getLocalPort(); }

    public void stop() {
        running = false;
        try { serverSocket.close(); } catch (Exception ignored) {}
        pool.shutdownNow();
    }

    @Override
    public void run() {
        while (running) {
            try {
                final Socket s = serverSocket.accept();
                pool.execute(new Runnable() {
                    @Override
                    public void run() { handle(s); }
                });
            } catch (Exception e) {
                if (!running) break;
            }
        }
    }

    private void handle(Socket socket) {
        InputStream in = null;
        OutputStream out = null;
        try {
            socket.setSoTimeout(15000);
            in = socket.getInputStream();
            out = socket.getOutputStream();

            String requestLine = readLine(in);
            if (requestLine == null) return;
            String[] parts = requestLine.split(" ");
            if (parts.length < 2) return;
            String method = parts[0].toUpperCase(Locale.ROOT);
            String rawPath = parts[1];

            Map<String, String> headers = new HashMap<>();
            int contentLength = 0;
            String line;
            while ((line = readLine(in)) != null && !line.isEmpty()) {
                int idx = line.indexOf(':');
                if (idx > 0) {
                    String k = line.substring(0, idx).trim().toLowerCase(Locale.ROOT);
                    String v = line.substring(idx + 1).trim();
                    headers.put(k, v);
                    if (k.equals("content-length")) {
                        try { contentLength = Integer.parseInt(v); } catch (Exception ignored) {}
                    }
                }
            }

            byte[] body = new byte[0];
            if (contentLength > 0 && contentLength < 1024 * 1024) {
                body = new byte[contentLength];
                int off = 0;
                while (off < body.length) {
                    int n = in.read(body, off, body.length - off);
                    if (n < 0) break;
                    off += n;
                }
            }

            String path = rawPath.split("\\?")[0];
            if (path.startsWith("/api/")) {
                proxy(out, method, rawPath, headers, body);
            } else {
                serveAsset(out, path);
            }
            out.flush();
        } catch (Exception ignored) {
        } finally {
            try { if (in != null) in.close(); } catch (Exception ignored) {}
            try { if (out != null) out.close(); } catch (Exception ignored) {}
            try { socket.close(); } catch (Exception ignored) {}
        }
    }

    /** 转发 API 请求到真实 HA，注入 Authorization。 */
    private void proxy(OutputStream out, String method, String rawPath,
                       Map<String, String> reqHeaders, byte[] body) throws Exception {
        String base = Prefs.getUrl(ctx).trim().replaceAll("/+$", "");
        String token = Prefs.getToken(ctx).trim();
        if (base.isEmpty() || token.isEmpty()) {
            send(out, 503, "application/json; charset=utf-8",
                    "{\"error\":\"未配置 HA 地址和令牌，请在设置里填写\"}".getBytes(StandardCharsets.UTF_8));
            return;
        }

        HttpURLConnection conn = null;
        try {
            URL url = new URL(base + rawPath);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod(method);
            conn.setConnectTimeout(12000);
            conn.setReadTimeout(15000);
            conn.setRequestProperty("Authorization", "Bearer " + token);
            conn.setRequestProperty("Accept", "application/json");
            String ct = reqHeaders.get("content-type");
            if (ct != null) conn.setRequestProperty("Content-Type", ct);
            if (body.length > 0) {
                conn.setDoOutput(true);
                OutputStream os = conn.getOutputStream();
                os.write(body);
                os.close();
            }

            int code = conn.getResponseCode();
            String respCt = conn.getContentType();
            if (respCt == null) respCt = "application/json; charset=utf-8";
            InputStream is = (code >= 400) ? conn.getErrorStream() : conn.getInputStream();
            byte[] data = readAll(is);
            send(out, code, respCt, data);
        } catch (Exception e) {
            String msg = e.getMessage() == null ? "连接失败" : e.getMessage().replace("\"", "'");
            send(out, 502, "application/json; charset=utf-8",
                    ("{\"error\":\"" + msg + "\"}").getBytes(StandardCharsets.UTF_8));
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    /** 从 assets/car-panel 提供静态文件。 */
    private void serveAsset(OutputStream out, String path) throws IOException {
        if (path.equals("/") || path.isEmpty()) path = "/index.html";
        if (path.contains("..")) {
            send(out, 404, "text/plain", "Not Found".getBytes(StandardCharsets.UTF_8));
            return;
        }
        String assetPath = "car-panel" + path;
        AssetManager am = ctx.getAssets();
        InputStream is = null;
        try {
            is = am.open(assetPath);
            send(out, 200, mime(path), readAll(is));
        } catch (IOException e) {
            send(out, 404, "text/plain; charset=utf-8", "Not Found".getBytes(StandardCharsets.UTF_8));
        } finally {
            if (is != null) { try { is.close(); } catch (Exception ignored) {} }
        }
    }

    private static void send(OutputStream out, int code, String contentType, byte[] body) throws IOException {
        String reason = (code == 200) ? "OK" : "Error";
        String head = "HTTP/1.1 " + code + " " + reason + "\r\n"
                + "Content-Type: " + contentType + "\r\n"
                + "Content-Length: " + body.length + "\r\n"
                + "Cache-Control: no-store\r\n"
                + "Access-Control-Allow-Origin: *\r\n"
                + "Connection: close\r\n\r\n";
        out.write(head.getBytes(StandardCharsets.US_ASCII));
        out.write(body);
    }

    private static String mime(String path) {
        String p = path.toLowerCase(Locale.ROOT);
        if (p.endsWith(".html")) return "text/html; charset=utf-8";
        if (p.endsWith(".css")) return "text/css; charset=utf-8";
        if (p.endsWith(".js")) return "application/javascript; charset=utf-8";
        if (p.endsWith(".json") || p.endsWith(".webmanifest")) return "application/manifest+json; charset=utf-8";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".glb")) return "model/gltf-binary";
        if (p.endsWith(".svg")) return "image/svg+xml";
        return "application/octet-stream";
    }

    private static byte[] readAll(InputStream is) throws IOException {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        if (is == null) return bos.toByteArray();
        byte[] buf = new byte[4096];
        int n;
        while ((n = is.read(buf)) > 0) bos.write(buf, 0, n);
        return bos.toByteArray();
    }

    /** 按 CRLF 逐字节读取一行。 */
    private static String readLine(InputStream in) throws IOException {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        int c;
        while ((c = in.read()) != -1) {
            if (c == '\r') continue;
            if (c == '\n') break;
            bos.write(c);
        }
        if (c == -1 && bos.size() == 0) return null;
        return new String(bos.toByteArray(), StandardCharsets.ISO_8859_1);
    }
}
