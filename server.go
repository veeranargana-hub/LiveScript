package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

const maxItems = 256

type item struct {
	Paragraph int    `json:"paragraph,omitempty"`
	ID        string `json:"id"`
	After     string `json:"after,omitempty"`
	Text      string `json:"text"`
	Revision  int    `json:"revision"`
	Final     bool   `json:"final"`
}

type event struct {
	Version  int    `json:"version"`
	Type     string `json:"type"`
	Sequence int    `json:"sequence"`
	Items    []item `json:"items,omitempty"`
	Item     *item  `json:"item,omitempty"`
	Viewers  int    `json:"viewers"`
}

type room struct {
	owner, invite string
	expires       time.Time
	minted        bool
	sequence      int
	items         []item
	viewers       map[chan event]context.CancelFunc
}

type limits struct {
	duration              time.Duration
	rooms, viewers, daily int
}

type server struct {
	limits     limits
	handshakes chan struct{}

	mu            sync.Mutex
	rooms         map[string]*room
	issued        []time.Time
	key, origin   string
	correctionKey string
	client        *http.Client
}

func secret() string {
	var b [32]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b[:])
}

func reply(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func reject(w http.ResponseWriter, status int, message string) {
	reply(w, status, map[string]string{"error": message})
}

func read(w http.ResponseWriter, r *http.Request, dst any) bool {
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 24<<10))
	d.DisallowUnknownFields()
	if d.Decode(dst) != nil || d.Decode(new(any)) != io.EOF {
		reject(w, 400, "Invalid request")
		return false
	}
	return true
}

func (s *server) sameOrigin(r *http.Request) bool {
	want := s.origin
	if want == "" {
		scheme := "http"
		if r.TLS != nil {
			scheme = "https"
		}
		want = scheme + "://" + r.Host
	}
	return r.Header.Get("Origin") == want
}

func (s *server) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) { reply(w, 200, map[string]bool{"ok": true}) })
	mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, r *http.Request) {
		status := 200
		if s.key == "" {
			status = 503
		}
		reply(w, status, map[string]bool{"ready": status == 200})
	})
	mux.HandleFunc("POST /api/sessions", s.create)
	mux.HandleFunc("POST /api/sessions/{id}/invite", s.rotate)
	mux.HandleFunc("POST /api/sessions/{id}/status", s.count)
	mux.HandleFunc("DELETE /api/sessions/{id}", s.end)
	mux.HandleFunc("POST /api/sessions/{id}/transcript", s.transcript)
	mux.HandleFunc("POST /api/sessions/{id}/openai-token", s.token)
	mux.HandleFunc("POST /api/sessions/{id}/correct", s.correct)
	mux.HandleFunc("GET /api/sessions/{id}/ws", s.watch)
	mux.Handle("/", assets())
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Permissions-Policy", "microphone=(self), camera=()")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; connect-src 'self' https://api.openai.com; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
		if strings.HasPrefix(r.URL.Path, "/api/") {
			w.Header().Set("Cache-Control", "no-store")
			if !s.sameOrigin(r) {
				reject(w, 403, "Invalid origin")
				return
			}
		}
		mux.ServeHTTP(w, r)
	})
}

func since(times []time.Time, cutoff time.Time) []time.Time {
	for len(times) > 0 && times[0].Before(cutoff) {
		times = times[1:]
	}
	return times
}

func (s *server) ownerCookie(r *http.Request, id, value string, maxAge int) *http.Cookie {
	return &http.Cookie{
		Name: "livescript_owner", Value: value, Path: "/api/sessions/" + id,
		HttpOnly: true, SameSite: http.SameSiteStrictMode,
		Secure: r.TLS != nil || strings.HasPrefix(s.origin, "https://"), MaxAge: maxAge,
	}
}

func (s *server) remove(id string, room *room) {
	for _, stop := range room.viewers {
		stop()
	}
	delete(s.rooms, id)
}

func (s *server) prune(now time.Time) {
	for id, room := range s.rooms {
		if !now.Before(room.expires) {
			s.remove(id, room)
		}
	}
}

func (s *server) create(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.prune(time.Now())
	if len(s.rooms) >= s.limits.rooms {
		reject(w, 429, "Session limit reached")
		return
	}
	id, invite, owner := secret(), secret(), secret()
	expiry := time.Now().Add(s.limits.duration)
	s.rooms[id] = &room{owner: owner, invite: invite, expires: expiry, viewers: make(map[chan event]context.CancelFunc)}
	http.SetCookie(w, s.ownerCookie(r, id, owner, int(s.limits.duration/time.Second)))
	reply(w, 201, map[string]any{"id": id, "invite": invite, "expires": expiry})
}

func (s *server) owned(w http.ResponseWriter, r *http.Request) *room {
	room := s.rooms[r.PathValue("id")]
	owner, err := r.Cookie("livescript_owner")
	if room == nil || err != nil || room.owner != owner.Value || !time.Now().Before(room.expires) {
		reject(w, 404, "Session unavailable")
		return nil
	}
	return room
}

func (s *server) count(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if room := s.owned(w, r); room != nil {
		reply(w, 200, map[string]int{"viewers": len(room.viewers)})
	}
}

func (s *server) rotate(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if room := s.owned(w, r); room != nil {
		room.invite = secret()
		for queue, stop := range room.viewers {
			delete(room.viewers, queue)
			stop()
		}
		reply(w, 200, map[string]string{"invite": room.invite})
	}
}

func (s *server) end(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if room := s.owned(w, r); room != nil {
		id := r.PathValue("id")
		s.remove(id, room)
		http.SetCookie(w, s.ownerCookie(r, id, "", -1))
		w.WriteHeader(204)
	}
}

func englishText(text string) bool {
	letters, latin := 0, 0
	for _, char := range text {
		if unicode.IsLetter(char) {
			letters++
			if unicode.In(char, unicode.Latin) {
				latin++
			}
		}
	}
	return letters == 0 || latin*100 >= letters*80
}

func (s *server) transcript(w http.ResponseWriter, r *http.Request) {
	var update item
	if !read(w, r, &update) {
		return
	}
	if len(update.ID) == 0 || len(update.ID) > 128 || len(update.After) > 128 || update.After == update.ID || len(update.Text) > 8192 || !utf8.ValidString(update.Text) || update.Revision < 1 {
		reject(w, 400, "Invalid transcript item")
		return
	}
	if !englishText(update.Text) {
		reply(w, 200, map[string]int{"viewers": 0})
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	room := s.owned(w, r)
	if room == nil {
		return
	}
	index := len(room.items)
	for i, old := range room.items {
		if old.ID == update.ID {
			if update.Revision <= old.Revision || (old.Final && (!update.Final || update.Text != old.Text)) {
				reply(w, 200, map[string]int{"viewers": len(room.viewers)})
				return
			}
			index = i
			break
		}
	}
	if index == len(room.items) {
		if len(room.items) == maxItems {
			room.items = room.items[1:]
		}
		room.items = append(room.items, update)
	} else {
		room.items[index] = update
	}
	room.sequence++
	msg := event{Version: 1, Type: "item", Sequence: room.sequence, Item: &update, Viewers: len(room.viewers)}
	for queue, stop := range room.viewers {
		select {
		case queue <- msg:
		default:
			delete(room.viewers, queue)
			stop()
		}
	}
	reply(w, 200, map[string]int{"viewers": len(room.viewers)})
}

func (s *server) watch(w http.ResponseWriter, r *http.Request) {
	select {
	case s.handshakes <- struct{}{}:
	default:
		reject(w, 429, "Too many pending connections")
		return
	}
	pending := true
	defer func() {
		if pending {
			<-s.handshakes
		}
	}()

	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true}) // Outer handler checks exact origin.
	if err != nil {
		return
	}
	defer conn.CloseNow()
	conn.SetReadLimit(512)
	authCtx, stopAuth := context.WithTimeout(r.Context(), 5*time.Second)
	var auth struct{ Invite string }
	err = wsjson.Read(authCtx, conn, &auth)
	stopAuth()
	<-s.handshakes
	pending = false
	if err != nil {
		return
	}
	s.mu.Lock()
	room := s.rooms[r.PathValue("id")]
	if room == nil || time.Now().After(room.expires) || subtle.ConstantTimeCompare([]byte(auth.Invite), []byte(room.invite)) != 1 || len(room.viewers) >= s.limits.viewers {
		s.mu.Unlock()
		_ = conn.Close(websocket.StatusPolicyViolation, "Session unavailable")
		return
	}
	queue := make(chan event, 32)
	ctx, stop := context.WithDeadline(r.Context(), room.expires)
	room.viewers[queue] = stop
	queue <- event{Version: 1, Type: "snapshot", Sequence: room.sequence, Items: append([]item(nil), room.items...), Viewers: len(room.viewers)}
	s.mu.Unlock()
	defer func() {
		stop()
		s.mu.Lock()
		delete(room.viewers, queue)
		s.mu.Unlock()
	}()
	ctx = conn.CloseRead(ctx)
	for {
		select {
		case <-ctx.Done():
			_ = conn.Close(websocket.StatusNormalClosure, "Session ended")
			return
		case message := <-queue:
			writeCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
			err := wsjson.Write(writeCtx, conn, message)
			cancel()
			if err != nil {
				return
			}
		}
	}
}

func (s *server) correct(w http.ResponseWriter, r *http.Request) {
	var body struct{ Text string }
	if !read(w, r, &body) {
		return
	}
	if len(body.Text) == 0 || len(body.Text) > 8192 || !utf8.ValidString(body.Text) {
		reject(w, 400, "Invalid transcript text")
		return
	}
	s.mu.Lock()
	room := s.owned(w, r)
	s.mu.Unlock()
	if room == nil {
		return
	}
	if s.correctionKey == "" {
		reject(w, 503, "English correction is not configured")
		return
	}
	prompt := "Correct only clear English speech recognition errors. Preserve meaning, wording, and punctuation. Never translate. Return unchanged if uncertain. Return only corrected text.\n\n" + body.Text
	payload, _ := json.Marshal(map[string]any{"model": "gpt-4.1-mini", "input": prompt, "max_output_tokens": 2048})
	req, err := http.NewRequestWithContext(r.Context(), "POST", "https://api.openai.com/v1/responses", bytes.NewReader(payload))
	if err != nil {
		reject(w, 502, "Could not correct transcript")
		return
	}
	req.Header.Set("Authorization", "Bearer "+s.correctionKey)
	req.Header.Set("Content-Type", "application/json")
	response, err := s.client.Do(req)
	if err != nil {
		reject(w, 502, "Correction service unavailable")
		return
	}
	defer response.Body.Close()
	var result struct {
		Output []struct{ Content []struct{ Text string } }
	}
	if response.StatusCode/100 != 2 || json.NewDecoder(io.LimitReader(response.Body, 1<<20)).Decode(&result) != nil {
		reject(w, 502, "Correction service rejected the request")
		return
	}
	for _, output := range result.Output {
		for _, content := range output.Content {
			if content.Text != "" {
				reply(w, 200, map[string]string{"text": content.Text})
				return
			}
		}
	}
	reject(w, 502, "Correction service returned no text")
}

func (s *server) token(w http.ResponseWriter, r *http.Request) {
	var body struct{ Keywords []string }
	if !read(w, r, &body) {
		return
	}
	if len(body.Keywords) > 32 {
		reject(w, 400, "Use at most 32 vocabulary terms")
		return
	}
	for _, term := range body.Keywords {
		if len(term) == 0 || len(term) > 80 || strings.ContainsAny(term, "\r\n\x00") {
			reject(w, 400, "Invalid vocabulary term")
			return
		}
	}
	s.mu.Lock()
	room := s.owned(w, r)
	if room == nil {
		s.mu.Unlock()
		return
	}
	if s.key == "" {
		s.mu.Unlock()
		reject(w, 503, "Live transcription requires server configuration")
		return
	}
	s.issued = since(s.issued, time.Now().Add(-24*time.Hour))
	if room.minted || len(s.issued) >= s.limits.daily {
		s.mu.Unlock()
		reject(w, 429, "Credential limit reached")
		return
	}
	room.minted = true
	s.issued = append(s.issued, time.Now())
	s.mu.Unlock()

	configuration := map[string]any{
		"expires_after": map[string]any{"anchor": "created_at", "seconds": 60},
		"session": map[string]any{"type": "transcription", "audio": map[string]any{"input": map[string]any{
			"transcription":  map[string]any{"model": "gpt-live-transcribe", "language": "en", "delay": "low", "keywords": body.Keywords},
			"turn_detection": nil,
		}}},
	}
	payload, _ := json.Marshal(configuration)
	req, err := http.NewRequestWithContext(r.Context(), "POST", "https://api.openai.com/v1/realtime/client_secrets", bytes.NewReader(payload))
	if err != nil {
		reject(w, 502, "Could not configure transcription")
		return
	}
	req.Header.Set("Authorization", "Bearer "+s.key)
	req.Header.Set("Content-Type", "application/json")
	response, err := s.client.Do(req)
	if err != nil {
		reject(w, 502, "Transcription provider unavailable")
		return
	}
	defer response.Body.Close()
	var value struct {
		Value string `json:"value"`
	}
	if response.StatusCode/100 != 2 || json.NewDecoder(io.LimitReader(response.Body, 1<<20)).Decode(&value) != nil || value.Value == "" {
		slog.Warn("transcription credential request failed", "status", response.StatusCode)
		reject(w, 502, "Transcription provider rejected the session")
		return
	}
	s.mu.Lock()
	active := s.rooms[r.PathValue("id")] == room && time.Now().Before(room.expires)
	s.mu.Unlock()
	if !active {
		reject(w, 409, "Session ended")
		return
	}
	reply(w, 200, value)
}

func configuredInt(name string, fallback, maximum int) int {
	value := os.Getenv(name)
	if value == "" {
		return fallback
	}
	n, err := strconv.Atoi(value)
	if err != nil || n < 1 || n > maximum {
		slog.Error("invalid positive limit", "variable", name, "maximum", maximum)
		os.Exit(1)
	}
	return n
}

func newServer() *server {
	return &server{
		limits: limits{
			duration: time.Duration(configuredInt("LIVESCRIPT_SESSION_MINUTES", 60, 120)) * time.Minute,
			rooms:    configuredInt("LIVESCRIPT_MAX_ROOMS", 4, 16),
			viewers:  configuredInt("LIVESCRIPT_MAX_VIEWERS", 64, 128),
			daily:    configuredInt("LIVESCRIPT_DAILY_TOKENS", 20, 1000),
		},
		handshakes:    make(chan struct{}, 64),
		key:           os.Getenv("OPENAI_API_KEY"),
		correctionKey: os.Getenv("OPENAI_API_KEY"),
		origin:        os.Getenv("LIVESCRIPT_ORIGIN"),
		rooms:         make(map[string]*room),
		client:        &http.Client{Timeout: 12 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
}

func main() {
	s := newServer()
	if s.origin != "" {
		u, err := url.Parse(s.origin)
		if err != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http") || s.origin != u.Scheme+"://"+u.Host {
			slog.Error("Set LIVESCRIPT_ORIGIN to an HTTP origin without a trailing slash")
			os.Exit(1)
		}
	}
	go func() {
		ticker := time.NewTicker(time.Minute)
		defer ticker.Stop()
		for now := range ticker.C {
			s.mu.Lock()
			s.prune(now)
			s.mu.Unlock()
		}
	}()
	addr := os.Getenv("LIVESCRIPT_ADDR")
	if addr == "" {
		addr = "127.0.0.1:8080"
	}
	httpServer := &http.Server{Addr: addr, Handler: s.handler(), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, WriteTimeout: 20 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 16 << 10}
	slog.Info("LiveScript listening", "address", addr)
	if err := httpServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		slog.Error("server stopped", "error", err)
		os.Exit(1)
	}
}
