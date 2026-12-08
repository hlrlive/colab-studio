package server

import (
	"fmt"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"

	"github.com/echohuhu/colab-studio/internal/backend"
	"github.com/echohuhu/colab-studio/internal/settings"
)

func extractClientIP(r *http.Request) net.IP {
	host, _, err := net.SplitHostPort(strings.TrimSpace(r.RemoteAddr))
	if err != nil {
		host = strings.TrimSpace(r.RemoteAddr)
	}
	host = strings.Trim(host, "[]")
	return net.ParseIP(host)
}

func isIPAllowed(ip net.IP, rawRules string) bool {
	trimmed := strings.TrimSpace(rawRules)
	if trimmed == "" {
		return true
	}
	if ip == nil {
		return false
	}
	// Always allow loopback so local health probes & MCP stay reachable.
	if ip.IsLoopback() {
		return true
	}
	fields := strings.FieldsFunc(trimmed, func(r rune) bool {
		return r == ',' || r == ';' || r == '\n' || r == '\r' || r == ' ' || r == '\t'
	})
	if len(fields) == 0 {
		return true
	}
	for _, rule := range fields {
		rule = strings.TrimSpace(rule)
		if rule == "" {
			continue
		}
		if rule == "*" || rule == "0.0.0.0/0" || rule == "::/0" {
			return true
		}
		if strings.Contains(rule, "/") {
			if _, cidr, err := net.ParseCIDR(rule); err == nil && cidr.Contains(ip) {
				return true
			}
			continue
		}
		if allowedIP := net.ParseIP(rule); allowedIP != nil && allowedIP.Equal(ip) {
			return true
		}
	}
	return false
}

func ipAllowlistMiddleware(b *backend.RealBackend, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cfg := settings.LoadSettings(b.Host.DataDir)
		if strings.TrimSpace(cfg.AllowedClientCidrs) != "" {
			clientIP := extractClientIP(r)
			if !isIPAllowed(clientIP, cfg.AllowedClientCidrs) {
				jsonResponse(w, http.StatusForbidden, map[string]any{
					"ok":    false,
					"error": fmt.Sprintf("client IP %v is not in allowedClientCidrs", clientIP),
				})
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func mountTunnelProxyRoutes(mux *http.ServeMux, b *backend.RealBackend) {
	handler := func(w http.ResponseWriter, r *http.Request) {
		trimmed := strings.TrimPrefix(r.URL.Path, "/proxy/")
		slashIdx := strings.IndexByte(trimmed, '/')
		var tunnelID, restPath string
		if slashIdx < 0 {
			tunnelID = trimmed
			restPath = "/"
		} else {
			tunnelID = trimmed[:slashIdx]
			restPath = trimmed[slashIdx:]
		}
		if tunnelID == "" {
			jsonResponse(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "missing tunnel id"})
			return
		}
		localPort, ok := b.GetTunnelLocalPort(tunnelID)
		if !ok {
			jsonResponse(w, http.StatusNotFound, map[string]any{"ok": false, "error": "tunnel not found or not running"})
			return
		}
		targetHost := strings.TrimSpace(settings.LoadSettings(b.Host.DataDir).TunnelBindHost)
		if targetHost == "" || targetHost == "0.0.0.0" || targetHost == "::" {
			targetHost = "127.0.0.1"
		}
		target, _ := url.Parse(fmt.Sprintf("http://%s:%d", targetHost, localPort))
		proxy := httputil.NewSingleHostReverseProxy(target)
		proxy.FlushInterval = -1
		origDirector := proxy.Director
		proxy.Director = func(req *http.Request) {
			origDirector(req)
			req.URL.Path = restPath
			req.URL.RawPath = ""
			req.Host = target.Host
		}
		proxy.ServeHTTP(w, r)
	}
	mux.HandleFunc("/proxy/", handler)
}
