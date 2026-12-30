package cloudmarkdown

import (
	"regexp"
	"strings"
)

// 轻量安全语法高亮，逐字移植 src/cloud/cloud-markdown.mjs 的 highlightCode：
// 先按 token 边界切分，每段只做一次 HTML 转义后包裹固定 span class，
// 绝不在已转义实体上做二次正则替换。

var keywordSets = map[string]map[string]bool{
	"javascript": toSet("as async await break case catch class const continue debugger default delete do else export extends finally for from function get if import in instanceof let new of return set static super switch throw try typeof void while with yield interface type enum implements readonly namespace declare abstract private protected public true false null undefined this"),
	"python":     toSet("and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield True False None self cls match case"),
	"bash":       toSet("if then else elif fi for in do done while until case esac function select time coproc local export readonly declare return break continue shift set unset trap echo cd"),
	"json":       toSet("true false null"),
	"java":       toSet("abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while record var true false null"),
	"sql":        toSet("select from where group by order having limit offset insert into values update set delete create table alter drop index join left right inner outer full on as and or not null is in exists between like union all distinct count sum avg max min case when then else end begin commit rollback"),
	"yaml":       toSet("true false null yes no on off"),
	"css":        toSet("important inherit initial unset var calc rgba url media supports keyframes from to and or not only screen"),
	"go":         toSet("break default func interface select case defer go map struct chan else goto package switch const fallthrough if range type continue for import return var nil true false string int int64 int32 uint bool error"),
	"rust":       toSet("as break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return static struct super trait true type unsafe use where while self Self Option Some None Result Ok Err"),
	"kotlin":     toSet("package import fun class object interface val var when if else for while do try catch finally throw return break continue in is as out vararg override private public protected internal companion data sealed abstract open final init constructor this super null true false Unit String Int Boolean"),
	"html":       toSet("script style div span p a img table thead tbody tr td th ul ol li h1 h2 h3 h4 h5 h6 section article header footer button input form label nav main code pre blockquote"),
	"cpp":        toSet("auto bool break case catch char class const constexpr continue default delete do double else enum explicit export extern false float for friend goto if inline int long mutable namespace new nullptr operator private protected public register return short signed sizeof static struct switch template this throw true try typedef typename union unsigned using virtual void volatile while"),
}

var (
	keywordsTS = func() map[string]bool {
		m := make(map[string]bool, len(keywordSets["javascript"])+10)
		for k, v := range keywordSets["javascript"] {
			m[k] = v
		}
		for _, k := range []string{"interface", "type", "enum", "implements", "readonly", "namespace", "declare", "abstract", "private", "protected", "public"} {
			m[k] = true
		}
		return m
	}()

	langAliases = map[string]string{
		"js": "javascript", "jsx": "javascript", "mjs": "javascript", "cjs": "javascript", "node": "javascript",
		"ts": "typescript", "tsx": "typescript",
		"py": "python", "python3": "python", "sh": "bash", "shell": "bash", "zsh": "bash", "console": "bash",
		"kt": "kotlin", "kts": "kotlin", "yml": "yaml", "rs": "rust", "golang": "go",
		"c": "cpp", "c++": "cpp", "cc": "cpp", "h": "cpp", "hpp": "cpp",
		"html": "html", "xml": "html", "vue": "html", "svg": "html", "scss": "css", "jsonc": "json",
	}

	rePython  = regexp.MustCompile(`(?m)(#.*$)|('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")|(\b\d[\w.]*\b)|([A-Za-z_][A-Za-z0-9_]*)`)
	reSQL     = regexp.MustCompile(`(?m)(--.*$)|('(?:''|[^'])*')|(\b\d[\w.]*\b)|([A-Za-z_][A-Za-z0-9_]*)`)
	reDefault = regexp.MustCompile(`(?m)(\/\/.*$|\/\*[\s\S]*?\*\/)|('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|` + "`" + `(?:\\.|[^` + "`" + `\\])*` + "`" + `)|(\b0x[\da-fA-F]+\b|\b\d[\w.]*\b)|([A-Za-z_$][\w$]*)`)
	reFnLook  = regexp.MustCompile(`^\s*\(`)
)

func init() {
	keywordSets["typescript"] = keywordsTS
}

func toSet(words string) map[string]bool {
	m := make(map[string]bool)
	for _, w := range strings.Fields(words) {
		m[w] = true
	}
	return m
}

// NormalizeLang 对齐 normalizeLang：去 language- 前缀、小写、别名归一。
func NormalizeLang(lang string) string {
	k := strings.ToLower(strings.TrimSpace(lang))
	k = strings.TrimPrefix(k, "language-")
	if v, ok := langAliases[k]; ok {
		return v
	}
	return k
}

// HighlightCode 返回带 span class 的高亮 HTML（每段仅转义一次）。
func HighlightCode(code, langRaw string) string {
	text := code
	lang := NormalizeLang(langRaw)
	if len([]rune(text)) > 200_000 || keywordSets[lang] == nil {
		return escapeHTML(text)
	}
	kw := keywordSets[lang]

	var re *regexp.Regexp
	switch lang {
	case "python", "bash", "yaml":
		re = rePython
	case "sql":
		re = reSQL
	default:
		re = reDefault
	}

	var out strings.Builder
	last := 0
	matches := re.FindAllStringSubmatchIndex(text, -1)
	for _, loc := range matches {
		// loc: [wholeStart, wholeEnd, g1s,g1e, g2s,g2e, g3s,g3e, g4s,g4e]
		start, end := loc[0], loc[1]
		if start > last {
			out.WriteString(escapeHTML(text[last:start]))
		}
		val := text[start:end]
		g1 := loc[2] >= 0
		g2 := loc[4] >= 0
		g3 := loc[6] >= 0
		g4 := loc[8] >= 0
		switch {
		case g1:
			out.WriteString(`<span class="tok-com">` + escapeHTML(val) + `</span>`)
		case g2:
			out.WriteString(`<span class="tok-str">` + escapeHTML(val) + `</span>`)
		case g3:
			out.WriteString(`<span class="tok-num">` + escapeHTML(val) + `</span>`)
		case lang == "json" && g4:
			out.WriteString(`<span class="tok-key">` + escapeHTML(val) + `</span>`)
		case kw[val]:
			out.WriteString(`<span class="tok-kw">` + escapeHTML(val) + `</span>`)
		case g4 && reFnLook.MatchString(text[end:]):
			out.WriteString(`<span class="tok-fn">` + escapeHTML(val) + `</span>`)
		default:
			out.WriteString(escapeHTML(val))
		}
		last = end
	}
	if last < len(text) {
		out.WriteString(escapeHTML(text[last:]))
	}
	return out.String()
}
