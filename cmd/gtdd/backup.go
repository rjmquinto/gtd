package main

import (
	"io"

	"gitea.internal.joshquinto.com/josh/gtd/internal/platform/backupcli"
)

// errUsage marks a usage error (bad flag, too many arguments); dispatch turns it
// into exit code 2.
var errUsage = backupcli.ErrUsage

// autoNamePattern matches an auto-named gtd backup, gtd-<stamp>.db
// (backupcli.Pattern documents the lockstep with sqlitex.BackupTimeFormat).
// The auth-<stamp>.db copy beside it is pruned by backupcli with its own
// pattern.
var autoNamePattern = backupcli.Pattern("gtd")

func defaultBackupDir(dbPath string) string { return backupcli.DefaultDir(dbPath) }

// runBackup implements `gtdd backup [path] [--keep N]` (platform/backupcli).
// It never calls store.Open — that runs migrations and writes meta.node_id.
// The primary copy is gtd.db; the shared auth.db is copied beside it with the
// same stamp, and skipped with a warning when it does not exist yet.
func runBackup(stdout, stderr io.Writer, args []string) error {
	cfg := loadConfig()
	return backupcli.Run(stdout, stderr, args, backupcli.Spec{
		BackupDir: cfg.backupDir,
		Sources: []backupcli.Source{
			{Prefix: "gtd", Path: cfg.dbPath, Required: true},
			{Prefix: "auth", Path: cfg.authDBPath},
		},
	})
}
