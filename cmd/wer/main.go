// Command wer measures word error rate for a reference and a hypothesis text file.
package main

import (
	"fmt"
	"os"
	"strings"
	"unicode"
)

func words(text string) []string {
	return strings.FieldsFunc(strings.ToLower(text), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsNumber(r) && r != '\''
	})
}

func wordErrors(reference, hypothesis []string) int {
	previous := make([]int, len(hypothesis)+1)
	current := make([]int, len(hypothesis)+1)
	for i := range previous {
		previous[i] = i
	}
	for i, word := range reference {
		current[0] = i + 1
		for j, candidate := range hypothesis {
			substitution := previous[j]
			if word != candidate {
				substitution++
			}
			current[j+1] = min(previous[j+1]+1, current[j]+1, substitution)
		}
		previous, current = current, previous
	}
	return previous[len(hypothesis)]
}

func run(args []string) error {
	if len(args) != 2 {
		return fmt.Errorf("usage: wer reference.txt hypothesis.txt")
	}
	ref, err := os.ReadFile(args[0])
	if err != nil {
		return err
	}
	hyp, err := os.ReadFile(args[1])
	if err != nil {
		return err
	}
	reference := words(string(ref))
	if len(reference) == 0 {
		return fmt.Errorf("reference has no words")
	}
	errors := wordErrors(reference, words(string(hyp)))
	fmt.Printf("Word error rate %.2f%% (%d edits / %d reference words)\n", 100*float64(errors)/float64(len(reference)), errors, len(reference))
	return nil
}

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
