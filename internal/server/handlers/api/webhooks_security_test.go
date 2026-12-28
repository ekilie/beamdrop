package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/ekilie/beamdrop/pkg/webhooks"
)

func TestWebhookCreate_RejectsInternalTargets(t *testing.T) {
	setupMiddlewareTestDB(t)
	webhooks.SetAllowPrivateTargets(false)
	h := NewWebhookHandler()

	for _, u := range []string{"http://169.254.169.254/latest/meta-data/", "http://127.0.0.1:7777/api/v1/keys", "http://localhost/"} {
		body, _ := json.Marshal(map[string]any{"url": u, "event_types": []string{"beamdrop.object.created"}})
		rec := httptest.NewRecorder()
		h.Handle(rec, httptest.NewRequest(http.MethodPost, "/api/webhooks", bytes.NewReader(body)))
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("%s: expected 400, got %d", u, rec.Code)
		}
		if !strings.Contains(rec.Body.String(), "internal addresses") {
			t.Fatalf("%s: unexpected error body %s", u, rec.Body.String())
		}
	}

	rec := httptest.NewRecorder()
	h.Handle(rec, httptest.NewRequest(http.MethodPatch, "/api/webhooks/1", strings.NewReader(`{"url":"http://10.0.0.1/"}`)))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("update to internal target: expected 400, got %d", rec.Code)
	}
}
