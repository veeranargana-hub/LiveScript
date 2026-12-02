package main

import "testing"

func TestWordErrors(t *testing.T) {
	for _, test := range []struct {
		reference, hypothesis string
		want                  int
	}{
		{"Hello, world!", "hello world", 0},
		{"we use Kubernetes", "we use Kubelet", 1},
		{"the API is ready", "API is ready now", 2},
		{"silence", "", 1},
	} {
		got := wordErrors(words(test.reference), words(test.hypothesis))
		if got != test.want {
			t.Errorf("%q vs %q: got %d edits, want %d", test.reference, test.hypothesis, got, test.want)
		}
	}
}
