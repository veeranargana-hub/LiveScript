package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

type fixture struct {
	t      testing.TB
	http   *httptest.Server
	cookie *http.Cookie
}

func (f *fixture) request(method, path, body string, status int, result any) {
	f.t.Helper()
	req, err := http.NewRequest(method, f.http.URL+path, strings.NewReader(body))
	if err != nil {
		f.t.Fatal(err)
	}
	req.Header.Set("Origin", f.http.URL)
	if f.cookie != nil {
		req.AddCookie(f.cookie)
	}
	res, err := f.http.Client().Do(req)
	if err != nil {
		f.t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != status {
		body, _ := io.ReadAll(res.Body)
		f.t.Fatalf("%s %s: got %d, want %d: %s", method, path, res.StatusCode, status, body)
	}
	if cookies := res.Cookies(); len(cookies) > 0 {
		f.cookie = cookies[0]
	}
	if result != nil {
		if err := json.NewDecoder(res.Body).Decode(result); err != nil {
			f.t.Fatal(err)
		}
	}
}

func (f *fixture) viewer(ctx context.Context, path, invite string) *websocket.Conn {
	f.t.Helper()
	conn, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(f.http.URL, "http")+path+"/ws",
		&websocket.DialOptions{HTTPHeader: http.Header{"Origin": []string{f.http.URL}}})
	if err != nil {
		f.t.Fatal(err)
	}
	f.t.Cleanup(func() { _ = conn.CloseNow() })
	if err := wsjson.Write(ctx, conn, map[string]string{"invite": invite}); err != nil {
		f.t.Fatal(err)
	}
	return conn
}

func readEvent(t testing.TB, ctx context.Context, conn *websocket.Conn) event {
	t.Helper()
	var message event
	if err := wsjson.Read(ctx, conn, &message); err != nil {
		t.Fatal(err)
	}
	return message
}

func setup(t testing.TB) (*fixture, string, string) {
	t.Helper()
	s := newServer()
	s.origin = ""
	s.key = "mock-key"
	s.client.Transport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
		var body struct {
			Session struct {
				Type  string
				Audio struct {
					Input struct {
						Transcription struct {
							Model, Language, Delay string
							Keywords               []string
						}
					}
				}
			}
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		config := body.Session.Audio.Input.Transcription
		if body.Session.Type != "transcription" || config.Model != "gpt-live-transcribe" || config.Language != "en" || config.Delay != "low" || len(config.Keywords) != 1 ||
			r.URL.String() != "https://api.openai.com/v1/realtime/client_secrets" || r.Header.Get("Authorization") != "Bearer mock-key" {
			t.Error("unexpected provider request")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(bytes.NewBufferString(`{"value":"mock-ephemeral","unused":"private"}`))}, nil
	})
	testServer := httptest.NewServer(s.handler())
	t.Cleanup(testServer.Close)
	f := &fixture{t: t, http: testServer}
	var room struct{ ID, Invite string }
	f.request("POST", "/api/sessions", "", 201, &room)
	return f, "/api/sessions/" + room.ID, room.Invite
}

func TestEnglishOnlyTranscript(t *testing.T) {
	for _, test := range []struct {
		text string
		want bool
	}{{"Hello there", true}, {"こんにちは", false}, {"hello привет", false}} {
		if got := englishText(test.text); got != test.want {
			t.Fatalf("englishText(%q) = %v", test.text, got)
		}
	}
}

func TestPrivateSession(t *testing.T) {
	f, path, invite := setup(t)
	otherBrowser := &fixture{t: t, http: f.http}
	otherBrowser.request("POST", path+"/status", "", 404, nil)
	otherBrowser.request("DELETE", path, "", 404, nil)
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()
	var token map[string]string
	f.request("POST", path+"/openai-token", `{"keywords":["Kubelet"]}`, 200, &token)
	if len(token) != 1 || token["value"] != "mock-ephemeral" {
		t.Fatal("invalid ephemeral response")
	}
	f.request("POST", path+"/openai-token", `{"keywords":["Kubelet"]}`, 429, nil)
	f.request("POST", path+"/transcript", `{"id":"a","text":"Cube lay","revision":1,"final":false}`, 200, nil)
	const viewers = 50
	connections := make([]*websocket.Conn, 0, viewers)
	for i := 0; i < viewers; i++ {
		conn := f.viewer(ctx, path, invite)
		snapshot := readEvent(t, ctx, conn)
		if snapshot.Type != "snapshot" || snapshot.Sequence != 1 || snapshot.Items[0].Text != "Cube lay" {
			t.Fatalf("unexpected snapshot: %+v", snapshot)
		}
		connections = append(connections, conn)
	}
	started := time.Now()
	f.request("POST", path+"/transcript", `{"id":"a","text":"Kubelet","revision":2,"final":true}`, 200, nil)
	for _, conn := range connections {
		message := readEvent(t, ctx, conn)
		if message.Type != "item" || message.Sequence != 2 || !message.Item.Final || message.Item.Text != "Kubelet" {
			t.Fatalf("unexpected revision: %+v", message)
		}
	}
	t.Logf("HTTP update through last of %d loopback WebSocket reads: %s", viewers, time.Since(started))
	f.request("POST", path+"/invite", "", 200, nil)
	old := f.viewer(ctx, path, invite)
	var frame event
	if err := wsjson.Read(ctx, old, &frame); websocket.CloseStatus(err) != websocket.StatusPolicyViolation {
		t.Fatalf("old invite status: %v", err)
	}
	f.request("DELETE", path, "", 204, nil)
	f.request("POST", path+"/status", "", 404, nil)
}

func TestOriginAndHealth(t *testing.T) {
	f, path, _ := setup(t)
	response, err := f.http.Client().Post(f.http.URL+path+"/openai-token", "application/json", strings.NewReader("{}"))
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	if response.StatusCode != 403 {
		t.Fatalf("wanted origin rejection, got %d", response.StatusCode)
	}
	f.request("GET", "/healthz", "", 200, nil)
	f.request("GET", "/", "", 200, nil)
}
