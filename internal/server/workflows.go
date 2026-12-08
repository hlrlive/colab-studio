package server

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/echohuhu/colab-studio/internal/backend"
)

func workflowsDir(dataDir string) string {
	return filepath.Join(dataDir, "workflows")
}

func resolveComfyURL(b *backend.RealBackend, explicit string) string {
	if u := strings.TrimRight(strings.TrimSpace(explicit), "/"); u != "" {
		return u
	}
	snap := b.GetStateSnapshot()
	for _, t := range snap.LocalTunnels {
		if t.Status == "connected" && (t.VMPort == 8188 || strings.Contains(strings.ToLower(t.URL), ":8188")) {
			return strings.TrimRight(t.URL, "/")
		}
	}
	return "http://127.0.0.1:8188"
}

func listHostWorkflows(dataDir string) []string {
	entries, err := os.ReadDir(workflowsDir(dataDir))
	if err != nil {
		return []string{}
	}
	out := make([]string, 0, len(entries))
	for _, e := range entries {
		if !e.IsDir() && strings.HasSuffix(strings.ToLower(e.Name()), ".json") {
			out = append(out, e.Name())
		}
	}
	return out
}

func mountWorkflowSyncRoutes(mux *http.ServeMux, b *backend.RealBackend) {
	client := &http.Client{Timeout: 20 * time.Second}

	mux.HandleFunc("GET /api/workflows", func(w http.ResponseWriter, _ *http.Request) {
		jsonResponse(w, http.StatusOK, map[string]any{
			"ok":        true,
			"workflows": listHostWorkflows(b.Host.DataDir),
		})
	})

	mux.HandleFunc("POST /api/workflows/pull", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			ComfyURL string `json:"comfyUrl"`
		}
		_ = readJSONBody(r, &body, true)
		base := resolveComfyURL(b, body.ComfyURL)

		resp, err := client.Get(base + "/api/userdata?dir=workflows")
		if err != nil {
			jsonErr(w, http.StatusBadGateway, fmt.Errorf("连接 ComfyUI 失败 (%s): %w", base, err))
			return
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			jsonErr(w, http.StatusBadGateway, fmt.Errorf("ComfyUI 返回 HTTP %d", resp.StatusCode))
			return
		}
		var names []string
		if err := json.NewDecoder(resp.Body).Decode(&names); err != nil {
			jsonErr(w, http.StatusBadGateway, fmt.Errorf("解析工作流列表失败: %w", err))
			return
		}

		dir := workflowsDir(b.Host.DataDir)
		if err := os.MkdirAll(dir, 0o755); err != nil {
			jsonErr(w, http.StatusInternalServerError, err)
			return
		}

		pulled := make([]string, 0)
		for _, name := range names {
			clean := filepath.Base(strings.TrimSpace(name))
			if clean == "" || !strings.HasSuffix(strings.ToLower(clean), ".json") {
				continue
			}
			encPath := url.PathEscape("workflows/" + clean)
			itemResp, err := client.Get(base + "/api/userdata/" + encPath)
			if err != nil {
				continue
			}
			raw, rerr := io.ReadAll(io.LimitReader(itemResp.Body, 8*1024*1024))
			itemResp.Body.Close()
			if rerr != nil || itemResp.StatusCode != http.StatusOK {
				continue
			}
			tmp := filepath.Join(dir, clean+".tmp")
			if err := os.WriteFile(tmp, raw, 0o600); err == nil {
				if err := os.Rename(tmp, filepath.Join(dir, clean)); err == nil {
					pulled = append(pulled, clean)
				}
			}
		}

		jsonResponse(w, http.StatusOK, map[string]any{
			"ok":        true,
			"comfyUrl":  base,
			"pulled":    pulled,
			"workflows": listHostWorkflows(b.Host.DataDir),
		})
	})

	mux.HandleFunc("POST /api/workflows/push", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			ComfyURL string `json:"comfyUrl"`
		}
		_ = readJSONBody(r, &body, true)
		base := resolveComfyURL(b, body.ComfyURL)

		dir := workflowsDir(b.Host.DataDir)
		names := listHostWorkflows(b.Host.DataDir)
		pushed := make([]string, 0, len(names))
		for _, name := range names {
			raw, err := os.ReadFile(filepath.Join(dir, name))
			if err != nil {
				continue
			}
			encPath := url.PathEscape("workflows/" + name)
			req, err := http.NewRequest(http.MethodPost, base+"/api/userdata/"+encPath+"?overwrite=true", bytes.NewReader(raw))
			if err != nil {
				continue
			}
			req.Header.Set("Content-Type", "application/json")
			resp, err := client.Do(req)
			if err != nil {
				jsonErr(w, http.StatusBadGateway, fmt.Errorf("推送工作流到 ComfyUI 失败 (%s): %w", base, err))
				return
			}
			resp.Body.Close()
			if resp.StatusCode >= 200 && resp.StatusCode < 300 {
				pushed = append(pushed, name)
			}
		}

		jsonResponse(w, http.StatusOK, map[string]any{
			"ok":        true,
			"comfyUrl":  base,
			"pushed":    pushed,
			"workflows": names,
		})
	})
}
