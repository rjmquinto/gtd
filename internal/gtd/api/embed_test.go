package api

import (
	"encoding/json"
	"io/fs"
	"net/http"
	"regexp"
	"strings"
	"testing"

	gtdweb "gitea.internal.joshquinto.com/josh/gtd/web/gtd"
)

func TestEmbedContainsPWAAssets(t *testing.T) {
	fsys := gtdweb.FS()
	required := []string{
		"index.html",
		"sw.js",
		"manifest.webmanifest",
		"icon.svg",
		"icons/icon-192.png",
		"icons/icon-512.png",
		"icons/icon-maskable-512.png",
	}
	for _, p := range required {
		if _, err := fs.Stat(fsys, p); err != nil {
			t.Errorf("missing from embed: %s (%v) — run make build-web", p, err)
		}
	}

	var assets int
	_ = fs.WalkDir(fsys, "assets", func(_ string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() {
			assets++
		}
		return nil
	})
	if assets == 0 {
		t.Error("no files under assets/ in the embed — run make build-web")
	}
}

func TestManifestURLsAreServable(t *testing.T) {
	h := newTestServer(t)

	raw, err := fs.ReadFile(gtdweb.FS(), "manifest.webmanifest")
	if err != nil {
		t.Fatalf("read embedded manifest: %v", err)
	}
	var m struct {
		StartURL    string `json:"start_url"`
		Scope       string `json:"scope"`
		ShareTarget struct {
			Action string `json:"action"`
		} `json:"share_target"`
		Icons []struct {
			Src string `json:"src"`
		} `json:"icons"`
		Shortcuts []struct {
			URL   string `json:"url"`
			Icons []struct {
				Src string `json:"src"`
			} `json:"icons"`
		} `json:"shortcuts"`
	}
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatalf("parse embedded manifest: %v", err)
	}

	urls := []string{m.StartURL, m.Scope, m.ShareTarget.Action}
	for _, ic := range m.Icons {
		urls = append(urls, ic.Src)
	}
	for _, sc := range m.Shortcuts {
		urls = append(urls, sc.URL)
		for _, ic := range sc.Icons {
			urls = append(urls, ic.Src)
		}
	}

	for _, u := range urls {
		if u == "" {
			t.Error("manifest has an empty URL member")
			continue
		}
		rec := get(t, h, http.MethodGet, u, nil)
		if rec.Code != http.StatusOK {
			t.Errorf("GET %s through the real handler = %d, want 200", u, rec.Code)
		}
	}
}

func TestServiceWorkerPrecachesShell(t *testing.T) {
	sw, err := fs.ReadFile(gtdweb.FS(), "sw.js")
	if err != nil {
		t.Fatalf("read embedded sw.js: %v", err)
	}
	body := string(sw)
	if !strings.Contains(body, "index.html") {
		t.Error("sw.js does not reference index.html in its precache list")
	}
	if strings.Contains(body, `"/api/`) || strings.Contains(body, `url:"api/`) {
		t.Error("sw.js precache/route list references /api/")
	}
	// The navigation fallback must exclude /api/ and /healthz, or an offline
	// navigation to those paths would be answered with the app shell.
	if !strings.Contains(body, "denylist") {
		t.Error("sw.js has no navigateFallbackDenylist")
	}
	if !strings.Contains(body, `/^\/api\//`) {
		t.Error("sw.js navigation denylist does not exclude /api/")
	}
}

func TestIndexHTMLReferencesOnlyEmbeddedAssets(t *testing.T) {
	fsys := gtdweb.FS()
	raw, err := fs.ReadFile(fsys, "index.html")
	if err != nil {
		t.Fatalf("read embedded index.html: %v", err)
	}

	re := regexp.MustCompile(`(?:src|href)="(/[^"]+)"`)
	matches := re.FindAllStringSubmatch(string(raw), -1)
	if len(matches) == 0 {
		t.Fatal("no root-relative asset references found in index.html")
	}
	for _, mm := range matches {
		p := strings.TrimPrefix(mm[1], "/")
		if i := strings.IndexAny(p, "?#"); i >= 0 {
			p = p[:i]
		}
		if _, err := fs.Stat(fsys, p); err != nil {
			t.Errorf("index.html references %s which is not in the embed (%v)", mm[1], err)
		}
	}
}
