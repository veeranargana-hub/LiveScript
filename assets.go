package main

import (
	"embed"
	"io/fs"
	"net/http"
)

//go:embed all:web/dist
var frontend embed.FS

func assets() http.Handler {
	root, err := fs.Sub(frontend, "web/dist")
	if err != nil {
		panic(err)
	}
	return http.FileServer(http.FS(root))
}
