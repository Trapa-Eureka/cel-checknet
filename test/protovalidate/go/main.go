package main

import (
	"encoding/json"
	"errors"
	"os"
	"sort"
	"strings"
	"time"

	"buf.build/go/protovalidate"
	"checknet.test/gen/comment"
	"google.golang.org/protobuf/proto"
)

func must(err error) {
	if err != nil {
		panic(err)
	}
}

func check(m proto.Message) string {
	err := protovalidate.Validate(m)
	var invalid *protovalidate.ValidationError
	if errors.As(err, &invalid) {
		var messages []string
		for _, v := range invalid.Violations {
			messages = append(messages, v.Proto.GetMessage())
		}
		return strings.Join(messages, "|")
	}
	must(err)
	return ""
}

func timed(text string) float64 {
	start := time.Now()
	check(&comment.Comment{Text: text})
	return float64(time.Since(start).Nanoseconds()) / 1e6
}

func main() {
	var in struct{ Texts, Timed []string }
	raw, err := os.ReadFile("../input.json")
	must(err)
	must(json.Unmarshal(raw, &in))
	var out struct {
		Answers   []string  `json:"answers"`
		Unchecked []string  `json:"unchecked"`
		First     float64   `json:"first"`
		Ms        []float64 `json:"ms"`
	}
	out.First = timed("hi")
	for _, t := range in.Texts {
		out.Answers = append(out.Answers, check(&comment.Comment{Text: t}))
		out.Unchecked = append(out.Unchecked, check(&comment.Unchecked{Text: t}))
	}
	for _, t := range in.Timed {
		var runs []float64
		for range 50 {
			runs = append(runs, timed(t))
		}
		sort.Float64s(runs)
		out.Ms = append(out.Ms, runs[25])
	}
	raw, err = json.Marshal(out)
	must(err)
	must(os.WriteFile("../out-go.json", raw, 0o644))
}
