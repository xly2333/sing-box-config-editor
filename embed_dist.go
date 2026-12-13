package sbedit

import "embed"

// DistFS embeds the built offline WebUI assets from dist/.
//
//go:embed all:dist
var DistFS embed.FS
