package sbedit

import "embed"

//go:embed all:dist
var DistFS embed.FS

//go:embed server/recover-nrpt.ps1
var RecoverNRPT string
