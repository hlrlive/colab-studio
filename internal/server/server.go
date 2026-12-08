package server

import (
	"net/http"

	"github.com/echohuhu/colab-studio/internal/backend"
	"github.com/echohuhu/colab-studio/internal/host"
	"github.com/echohuhu/colab-studio/internal/webui"
)

type Options struct {
	Port     int
	Host     *host.HostToolchain
	AutoSync bool
}

type StudioApp struct {
	Backend *backend.RealBackend
	Handler http.Handler
}

func New(opts Options) *StudioApp {
	port := opts.Port
	if port == 0 {
		port = 4780
	}
	b := backend.NewRealBackend(backend.Options{
		Host: opts.Host,
		Port: port,
	})
	if opts.AutoSync {
		go b.SyncAll()
	}

	mux := http.NewServeMux()
	mountAPIRoutes(mux, b)
	mountMCPRoutes(mux, b)
	mountTunnelProxyRoutes(mux, b)
	mountWorkflowSyncRoutes(mux, b)
	mux.Handle("/", webui.Handler())

	return &StudioApp{
		Backend: b,
		Handler: ipAllowlistMiddleware(b, mux),
	}
}

func (a *StudioApp) Dispose() {
	a.Backend.Dispose()
}
