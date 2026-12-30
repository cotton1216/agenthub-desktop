(() => {
  var __defProp = Object.defineProperty;
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };

  // ../../workspace-sdd/agenthub-desktop/node_modules/mdurl/index.mjs
  var mdurl_exports = {};
  __export(mdurl_exports, {
    decode: () => decode_default,
    encode: () => encode_default,
    format: () => format,
    parse: () => parse_default
  });

  // ../../workspace-sdd/agenthub-desktop/node_modules/mdurl/lib/decode.mjs
  var decodeCache = {};
  function getDecodeCache(exclude) {
    let cache = decodeCache[exclude];
    if (cache) {
      return cache;
    }
    cache = decodeCache[exclude] = [];
    for (let i = 0; i < 128; i++) {
      const ch = String.fromCharCode(i);
      cache.push(ch);
    }
    for (let i = 0; i < exclude.length; i++) {
      const ch = exclude.charCodeAt(i);
      cache[ch] = "%" + ("0" + ch.toString(16).toUpperCase()).slice(-2);
    }
    return cache;
  }
  function decode(string, exclude) {
    if (typeof exclude !== "string") {
      exclude = decode.defaultChars;
    }
    const cache = getDecodeCache(exclude);
    return string.replace(/(%[a-f0-9]{2})+/gi, function(seq) {
      let result = "";
      for (let i = 0, l = seq.length; i < l; i += 3) {
        const b1 = parseInt(seq.slice(i + 1, i + 3), 16);
        if (b1 < 128) {
          result += cache[b1];
          continue;
        }
        if ((b1 & 224) === 192 && i + 3 < l) {
          const b2 = parseInt(seq.slice(i + 4, i + 6), 16);
          if ((b2 & 192) === 128) {
            const chr = b1 << 6 & 1984 | b2 & 63;
            if (chr < 128) {
              result += "\uFFFD\uFFFD";
            } else {
              result += String.fromCharCode(chr);
            }
            i += 3;
            continue;
          }
        }
        if ((b1 & 240) === 224 && i + 6 < l) {
          const b2 = parseInt(seq.slice(i + 4, i + 6), 16);
          const b3 = parseInt(seq.slice(i + 7, i + 9), 16);
          if ((b2 & 192) === 128 && (b3 & 192) === 128) {
            const chr = b1 << 12 & 61440 | b2 << 6 & 4032 | b3 & 63;
            if (chr < 2048 || chr >= 55296 && chr <= 57343) {
              result += "\uFFFD\uFFFD\uFFFD";
            } else {
              result += String.fromCharCode(chr);
            }
            i += 6;
            continue;
          }
        }
        if ((b1 & 248) === 240 && i + 9 < l) {
          const b2 = parseInt(seq.slice(i + 4, i + 6), 16);
          const b3 = parseInt(seq.slice(i + 7, i + 9), 16);
          const b4 = parseInt(seq.slice(i + 10, i + 12), 16);
          if ((b2 & 192) === 128 && (b3 & 192) === 128 && (b4 & 192) === 128) {
            let chr = b1 << 18 & 1835008 | b2 << 12 & 258048 | b3 << 6 & 4032 | b4 & 63;
            if (chr < 65536 || chr > 1114111) {
              result += "\uFFFD\uFFFD\uFFFD\uFFFD";
            } else {
              chr -= 65536;
              result += String.fromCharCode(55296 + (chr >> 10), 56320 + (chr & 1023));
            }
            i += 9;
            continue;
          }
        }
        result += "\uFFFD";
      }
      return result;
    });
  }
  decode.defaultChars = ";/?:@&=+$,#";
  decode.componentChars = "";
  var decode_default = decode;

  // ../../workspace-sdd/agenthub-desktop/node_modules/mdurl/lib/encode.mjs
  var encodeCache = {};
  function getEncodeCache(exclude) {
    let cache = encodeCache[exclude];
    if (cache) {
      return cache;
    }
    cache = encodeCache[exclude] = [];
    for (let i = 0; i < 128; i++) {
      const ch = String.fromCharCode(i);
      if (/^[0-9a-z]$/i.test(ch)) {
        cache.push(ch);
      } else {
        cache.push("%" + ("0" + i.toString(16).toUpperCase()).slice(-2));
      }
    }
    for (let i = 0; i < exclude.length; i++) {
      cache[exclude.charCodeAt(i)] = exclude[i];
    }
    return cache;
  }
  function encode(string, exclude, keepEscaped) {
    if (typeof exclude !== "string") {
      keepEscaped = exclude;
      exclude = encode.defaultChars;
    }
    if (typeof keepEscaped === "undefined") {
      keepEscaped = true;
    }
    const cache = getEncodeCache(exclude);
    let result = "";
    for (let i = 0, l = string.length; i < l; i++) {
      const code2 = string.charCodeAt(i);
      if (keepEscaped && code2 === 37 && i + 2 < l) {
        if (/^[0-9a-f]{2}$/i.test(string.slice(i + 1, i + 3))) {
          result += string.slice(i, i + 3);
          i += 2;
          continue;
        }
      }
      if (code2 < 128) {
        result += cache[code2];
        continue;
      }
      if (code2 >= 55296 && code2 <= 57343) {
        if (code2 >= 55296 && code2 <= 56319 && i + 1 < l) {
          const nextCode = string.charCodeAt(i + 1);
          if (nextCode >= 56320 && nextCode <= 57343) {
            result += encodeURIComponent(string[i] + string[i + 1]);
            i++;
            continue;
          }
        }
        result += "%EF%BF%BD";
        continue;
      }
      result += encodeURIComponent(string[i]);
    }
    return result;
  }
  encode.defaultChars = ";/?:@&=+$,-_.!~*'()#";
  encode.componentChars = "-_.!~*'()";
  var encode_default = encode;

  // ../../workspace-sdd/agenthub-desktop/node_modules/mdurl/lib/format.mjs
  function format(url) {
    let result = "";
    result += url.protocol || "";
    result += url.slashes ? "//" : "";
    result += url.auth ? url.auth + "@" : "";
    if (url.hostname && url.hostname.indexOf(":") !== -1) {
      result += "[" + url.hostname + "]";
    } else {
      result += url.hostname || "";
    }
    result += url.port ? ":" + url.port : "";
    result += url.pathname || "";
    result += url.search || "";
    result += url.hash || "";
    return result;
  }

  // ../../workspace-sdd/agenthub-desktop/node_modules/mdurl/lib/parse.mjs
  function Url() {
    this.protocol = null;
    this.slashes = null;
    this.auth = null;
    this.port = null;
    this.hostname = null;
    this.hash = null;
    this.search = null;
    this.pathname = null;
  }
  var protocolPattern = /^([a-z0-9.+-]+:)/i;
  var portPattern = /:[0-9]*$/;
  var simplePathPattern = /^(\/\/?(?!\/)[^\?\s]*)(\?[^\s]*)?$/;
  var delims = ["<", ">", '"', "`", " ", "\r", "\n", "	"];
  var unwise = ["{", "}", "|", "\\", "^", "`"].concat(delims);
  var autoEscape = ["'"].concat(unwise);
  var nonHostChars = ["%", "/", "?", ";", "#"].concat(autoEscape);
  var hostEndingChars = ["/", "?", "#"];
  var hostnameMaxLen = 255;
  var hostnamePartPattern = /^[+a-z0-9A-Z_-]{0,63}$/;
  var hostnamePartStart = /^([+a-z0-9A-Z_-]{0,63})(.*)$/;
  var hostlessProtocol = {
    javascript: true,
    "javascript:": true
  };
  var slashedProtocol = {
    http: true,
    https: true,
    ftp: true,
    gopher: true,
    file: true,
    "http:": true,
    "https:": true,
    "ftp:": true,
    "gopher:": true,
    "file:": true
  };
  function urlParse(url, slashesDenoteHost) {
    if (url && url instanceof Url) return url;
    const u = new Url();
    u.parse(url, slashesDenoteHost);
    return u;
  }
  Url.prototype.parse = function(url, slashesDenoteHost) {
    let lowerProto, hec, slashes;
    let rest = url;
    rest = rest.trim();
    if (!slashesDenoteHost && url.split("#").length === 1) {
      const simplePath = simplePathPattern.exec(rest);
      if (simplePath) {
        this.pathname = simplePath[1];
        if (simplePath[2]) {
          this.search = simplePath[2];
        }
        return this;
      }
    }
    let proto = protocolPattern.exec(rest);
    if (proto) {
      proto = proto[0];
      lowerProto = proto.toLowerCase();
      this.protocol = proto;
      rest = rest.substr(proto.length);
    }
    if (slashesDenoteHost || proto || rest.match(/^\/\/[^@\/]+@[^@\/]+/)) {
      slashes = rest.substr(0, 2) === "//";
      if (slashes && !(proto && hostlessProtocol[proto])) {
        rest = rest.substr(2);
        this.slashes = true;
      }
    }
    if (!hostlessProtocol[proto] && (slashes || proto && !slashedProtocol[proto])) {
      let hostEnd = -1;
      for (let i = 0; i < hostEndingChars.length; i++) {
        hec = rest.indexOf(hostEndingChars[i]);
        if (hec !== -1 && (hostEnd === -1 || hec < hostEnd)) {
          hostEnd = hec;
        }
      }
      let auth, atSign;
      if (hostEnd === -1) {
        atSign = rest.lastIndexOf("@");
      } else {
        atSign = rest.lastIndexOf("@", hostEnd);
      }
      if (atSign !== -1) {
        auth = rest.slice(0, atSign);
        rest = rest.slice(atSign + 1);
        this.auth = auth;
      }
      hostEnd = -1;
      for (let i = 0; i < nonHostChars.length; i++) {
        hec = rest.indexOf(nonHostChars[i]);
        if (hec !== -1 && (hostEnd === -1 || hec < hostEnd)) {
          hostEnd = hec;
        }
      }
      if (hostEnd === -1) {
        hostEnd = rest.length;
      }
      if (rest[hostEnd - 1] === ":") {
        hostEnd--;
      }
      const host = rest.slice(0, hostEnd);
      rest = rest.slice(hostEnd);
      this.parseHost(host);
      this.hostname = this.hostname || "";
      const ipv6Hostname = this.hostname[0] === "[" && this.hostname[this.hostname.length - 1] === "]";
      if (!ipv6Hostname) {
        const hostparts = this.hostname.split(/\./);
        for (let i = 0, l = hostparts.length; i < l; i++) {
          const part = hostparts[i];
          if (!part) {
            continue;
          }
          if (!part.match(hostnamePartPattern)) {
            let newpart = "";
            for (let j = 0, k = part.length; j < k; j++) {
              if (part.charCodeAt(j) > 127) {
                newpart += "x";
              } else {
                newpart += part[j];
              }
            }
            if (!newpart.match(hostnamePartPattern)) {
              const validParts = hostparts.slice(0, i);
              const notHost = hostparts.slice(i + 1);
              const bit = part.match(hostnamePartStart);
              if (bit) {
                validParts.push(bit[1]);
                notHost.unshift(bit[2]);
              }
              if (notHost.length) {
                rest = notHost.join(".") + rest;
              }
              this.hostname = validParts.join(".");
              break;
            }
          }
        }
      }
      if (this.hostname.length > hostnameMaxLen) {
        this.hostname = "";
      }
      if (ipv6Hostname) {
        this.hostname = this.hostname.substr(1, this.hostname.length - 2);
      }
    }
    const hash = rest.indexOf("#");
    if (hash !== -1) {
      this.hash = rest.substr(hash);
      rest = rest.slice(0, hash);
    }
    const qm = rest.indexOf("?");
    if (qm !== -1) {
      this.search = rest.substr(qm);
      rest = rest.slice(0, qm);
    }
    if (rest) {
      this.pathname = rest;
    }
    if (slashedProtocol[lowerProto] && this.hostname && !this.pathname) {
      this.pathname = "";
    }
    return this;
  };
  Url.prototype.parseHost = function(host) {
    let port = portPattern.exec(host);
    if (port) {
      port = port[0];
      if (port !== ":") {
        this.port = port.substr(1);
      }
      host = host.substr(0, host.length - port.length);
    }
    if (host) {
      this.hostname = host;
    }
  };
  var parse_default = urlParse;

  // ../../workspace-sdd/agenthub-desktop/node_modules/uc.micro/build/index.mjs
  var build_exports = {};
  __export(build_exports, {
    Any: () => Any,
    Cc: () => Cc,
    Cf: () => Cf,
    P: () => P,
    S: () => S,
    Z: () => Z
  });
  var Any = /[\0-\uD7FF\uE000-\uFFFF]|[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:[^\uD800-\uDBFF]|^)[\uDC00-\uDFFF]/;
  var Cc = /[\0-\x1F\x7F-\x9F]/;
  var Cf = /[\xAD\u0600-\u0605\u061C\u06DD\u070F\u0890\u0891\u08E2\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF\uFFF9-\uFFFB]|\uD804[\uDCBD\uDCCD]|\uD80D[\uDC30-\uDC3F]|\uD82F[\uDCA0-\uDCA3]|\uD834[\uDD73-\uDD7A]|\uDB40[\uDC01\uDC20-\uDC7F]/;
  var P = /[!-#%-\*,-\/:;\?@\[-\]_\{\}\xA1\xA7\xAB\xB6\xB7\xBB\xBF\u037E\u0387\u055A-\u055F\u0589\u058A\u05BE\u05C0\u05C3\u05C6\u05F3\u05F4\u0609\u060A\u060C\u060D\u061B\u061D-\u061F\u066A-\u066D\u06D4\u0700-\u070D\u07F7-\u07F9\u0830-\u083E\u085E\u0964\u0965\u0970\u09FD\u0A76\u0AF0\u0C77\u0C84\u0DF4\u0E4F\u0E5A\u0E5B\u0F04-\u0F12\u0F14\u0F3A-\u0F3D\u0F85\u0FD0-\u0FD4\u0FD9\u0FDA\u104A-\u104F\u10FB\u1360-\u1368\u1400\u166E\u169B\u169C\u16EB-\u16ED\u1735\u1736\u17D4-\u17D6\u17D8-\u17DA\u1800-\u180A\u1944\u1945\u1A1E\u1A1F\u1AA0-\u1AA6\u1AA8-\u1AAD\u1B4E\u1B4F\u1B5A-\u1B60\u1B7D-\u1B7F\u1BFC-\u1BFF\u1C3B-\u1C3F\u1C7E\u1C7F\u1CC0-\u1CC7\u1CD3\u2010-\u2027\u2030-\u2043\u2045-\u2051\u2053-\u205E\u207D\u207E\u208D\u208E\u2308-\u230B\u2329\u232A\u2768-\u2775\u27C5\u27C6\u27E6-\u27EF\u2983-\u2998\u29D8-\u29DB\u29FC\u29FD\u2CF9-\u2CFC\u2CFE\u2CFF\u2D70\u2E00-\u2E2E\u2E30-\u2E4F\u2E52-\u2E5D\u3001-\u3003\u3008-\u3011\u3014-\u301F\u3030\u303D\u30A0\u30FB\uA4FE\uA4FF\uA60D-\uA60F\uA673\uA67E\uA6F2-\uA6F7\uA874-\uA877\uA8CE\uA8CF\uA8F8-\uA8FA\uA8FC\uA92E\uA92F\uA95F\uA9C1-\uA9CD\uA9DE\uA9DF\uAA5C-\uAA5F\uAADE\uAADF\uAAF0\uAAF1\uABEB\uFD3E\uFD3F\uFE10-\uFE19\uFE30-\uFE52\uFE54-\uFE61\uFE63\uFE68\uFE6A\uFE6B\uFF01-\uFF03\uFF05-\uFF0A\uFF0C-\uFF0F\uFF1A\uFF1B\uFF1F\uFF20\uFF3B-\uFF3D\uFF3F\uFF5B\uFF5D\uFF5F-\uFF65]|\uD800[\uDD00-\uDD02\uDF9F\uDFD0]|\uD801\uDD6F|\uD802[\uDC57\uDD1F\uDD3F\uDE50-\uDE58\uDE7F\uDEF0-\uDEF6\uDF39-\uDF3F\uDF99-\uDF9C]|\uD803[\uDD6E\uDEAD\uDED0\uDF55-\uDF59\uDF86-\uDF89]|\uD804[\uDC47-\uDC4D\uDCBB\uDCBC\uDCBE-\uDCC1\uDD40-\uDD43\uDD74\uDD75\uDDC5-\uDDC8\uDDCD\uDDDB\uDDDD-\uDDDF\uDE38-\uDE3D\uDEA9\uDFD4\uDFD5\uDFD7\uDFD8]|\uD805[\uDC4B-\uDC4F\uDC5A\uDC5B\uDC5D\uDCC6\uDDC1-\uDDD7\uDE41-\uDE43\uDE60-\uDE6C\uDEB9\uDF3C-\uDF3E]|\uD806[\uDC3B\uDD44-\uDD46\uDDE2\uDE3F-\uDE46\uDE9A-\uDE9C\uDE9E-\uDEA2\uDF00-\uDF09\uDFE1]|\uD807[\uDC41-\uDC45\uDC70\uDC71\uDEF7\uDEF8\uDF43-\uDF4F\uDFFF]|\uD809[\uDC70-\uDC74]|\uD80B[\uDFF1\uDFF2]|\uD81A[\uDE6E\uDE6F\uDEF5\uDF37-\uDF3B\uDF44]|\uD81B[\uDD6D-\uDD6F\uDE97-\uDE9A\uDFE2]|\uD82F\uDC9F|\uD836[\uDE87-\uDE8B]|\uD839\uDDFF|\uD83A[\uDD5E\uDD5F]/;
  var S = /[\$\+<->\^`\|~\xA2-\xA6\xA8\xA9\xAC\xAE-\xB1\xB4\xB8\xD7\xF7\u02C2-\u02C5\u02D2-\u02DF\u02E5-\u02EB\u02ED\u02EF-\u02FF\u0375\u0384\u0385\u03F6\u0482\u058D-\u058F\u0606-\u0608\u060B\u060E\u060F\u06DE\u06E9\u06FD\u06FE\u07F6\u07FE\u07FF\u0888\u09F2\u09F3\u09FA\u09FB\u0AF1\u0B70\u0BF3-\u0BFA\u0C7F\u0D4F\u0D79\u0E3F\u0F01-\u0F03\u0F13\u0F15-\u0F17\u0F1A-\u0F1F\u0F34\u0F36\u0F38\u0FBE-\u0FC5\u0FC7-\u0FCC\u0FCE\u0FCF\u0FD5-\u0FD8\u109E\u109F\u1390-\u1399\u166D\u17DB\u1940\u19DE-\u19FF\u1B61-\u1B6A\u1B74-\u1B7C\u1FBD\u1FBF-\u1FC1\u1FCD-\u1FCF\u1FDD-\u1FDF\u1FED-\u1FEF\u1FFD\u1FFE\u2044\u2052\u207A-\u207C\u208A-\u208C\u20A0-\u20C1\u2100\u2101\u2103-\u2106\u2108\u2109\u2114\u2116-\u2118\u211E-\u2123\u2125\u2127\u2129\u212E\u213A\u213B\u2140-\u2144\u214A-\u214D\u214F\u218A\u218B\u2190-\u2307\u230C-\u2328\u232B-\u2429\u2440-\u244A\u249C-\u24E9\u2500-\u2767\u2794-\u27C4\u27C7-\u27E5\u27F0-\u2982\u2999-\u29D7\u29DC-\u29FB\u29FE-\u2B73\u2B76-\u2BFF\u2CE5-\u2CEA\u2E50\u2E51\u2E80-\u2E99\u2E9B-\u2EF3\u2F00-\u2FD5\u2FF0-\u2FFF\u3004\u3012\u3013\u3020\u3036\u3037\u303E\u303F\u309B\u309C\u3190\u3191\u3196-\u319F\u31C0-\u31E5\u31EF\u3200-\u321E\u322A-\u3247\u3250\u3260-\u327F\u328A-\u32B0\u32C0-\u33FF\u4DC0-\u4DFF\uA490-\uA4C6\uA700-\uA716\uA720\uA721\uA789\uA78A\uA828-\uA82B\uA836-\uA839\uAA77-\uAA79\uAB5B\uAB6A\uAB6B\uFB29\uFBB2-\uFBD2\uFD40-\uFD4F\uFD90\uFD91\uFDC8-\uFDCF\uFDFC-\uFDFF\uFE62\uFE64-\uFE66\uFE69\uFF04\uFF0B\uFF1C-\uFF1E\uFF3E\uFF40\uFF5C\uFF5E\uFFE0-\uFFE6\uFFE8-\uFFEE\uFFFC\uFFFD]|\uD800[\uDD37-\uDD3F\uDD79-\uDD89\uDD8C-\uDD8E\uDD90-\uDD9C\uDDA0\uDDD0-\uDDFC]|\uD802[\uDC77\uDC78\uDEC8]|\uD803[\uDD8E\uDD8F\uDED1-\uDED8]|\uD805\uDF3F|\uD807[\uDFD5-\uDFF1]|\uD81A[\uDF3C-\uDF3F\uDF45]|\uD82F\uDC9C|\uD833[\uDC00-\uDCEF\uDCFA-\uDCFC\uDD00-\uDEB3\uDEBA-\uDED0\uDEE0-\uDEF0\uDF50-\uDFC3]|\uD834[\uDC00-\uDCF5\uDD00-\uDD26\uDD29-\uDD64\uDD6A-\uDD6C\uDD83\uDD84\uDD8C-\uDDA9\uDDAE-\uDDEA\uDE00-\uDE41\uDE45\uDF00-\uDF56]|\uD835[\uDEC1\uDEDB\uDEFB\uDF15\uDF35\uDF4F\uDF6F\uDF89\uDFA9\uDFC3]|\uD836[\uDC00-\uDDFF\uDE37-\uDE3A\uDE6D-\uDE74\uDE76-\uDE83\uDE85\uDE86]|\uD838[\uDD4F\uDEFF]|\uD83B[\uDCAC\uDCB0\uDD2E\uDEF0\uDEF1]|\uD83C[\uDC00-\uDC2B\uDC30-\uDC93\uDCA0-\uDCAE\uDCB1-\uDCBF\uDCC1-\uDCCF\uDCD1-\uDCF5\uDD0D-\uDDAD\uDDE6-\uDE02\uDE10-\uDE3B\uDE40-\uDE48\uDE50\uDE51\uDE60-\uDE65\uDF00-\uDFFF]|\uD83D[\uDC00-\uDED8\uDEDC-\uDEEC\uDEF0-\uDEFC\uDF00-\uDFD9\uDFE0-\uDFEB\uDFF0]|\uD83E[\uDC00-\uDC0B\uDC10-\uDC47\uDC50-\uDC59\uDC60-\uDC87\uDC90-\uDCAD\uDCB0-\uDCBB\uDCC0\uDCC1\uDCD0-\uDCD8\uDD00-\uDE57\uDE60-\uDE6D\uDE70-\uDE7C\uDE80-\uDE8A\uDE8E-\uDEC6\uDEC8\uDECD-\uDEDC\uDEDF-\uDEEA\uDEEF-\uDEF8\uDF00-\uDF92\uDF94-\uDFEF\uDFFA]/;
  var Z = /[ \xA0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]/;

  // ../../workspace-sdd/agenthub-desktop/node_modules/entities/dist/decode-codepoint.js
  var c1 = [
    8364,
    0,
    8218,
    402,
    8222,
    8230,
    8224,
    8225,
    710,
    8240,
    352,
    8249,
    338,
    0,
    381,
    0,
    0,
    8216,
    8217,
    8220,
    8221,
    8226,
    8211,
    8212,
    732,
    8482,
    353,
    8250,
    339,
    0,
    382,
    376
  ];
  function isInvalidCodePoint(codePoint) {
    return codePoint === 0 || codePoint >= 55296 && codePoint <= 57343 || codePoint > 1114111;
  }
  function replaceCodePoint(codePoint) {
    if (isInvalidCodePoint(codePoint)) {
      return 65533;
    }
    if (codePoint >= 128 && codePoint <= 159) {
      return c1[codePoint - 128] || codePoint;
    }
    return codePoint;
  }
  function codePointToString(codePoint) {
    return codePoint - 1 >>> 0 < 127 || codePoint - 160 >>> 0 < 55136 ? String.fromCharCode(codePoint) : String.fromCodePoint(replaceCodePoint(codePoint));
  }

  // ../../workspace-sdd/agenthub-desktop/node_modules/entities/dist/internal/decode-shared.js
  var BASE91_INVERSE = /* @__PURE__ */ (() => {
    const table2 = new Uint8Array(127);
    let code2 = 0;
    for (let char = 33; char <= 126; char++) {
      if (char !== 34 && char !== 36 && char !== 92) {
        table2[char] = code2++;
      }
    }
    return table2;
  })();
  function decodeTrieDict(input, resultLength, atomCount, dict1AtomCount, ngramCount, dictSize) {
    const base2 = 91;
    const inputLength = input.length;
    const twoCharBias = dictSize * (base2 - 1);
    let pos = 0;
    const readSlotCode = () => {
      const c12 = BASE91_INVERSE[input.charCodeAt(pos++)];
      return c12 < dictSize ? c12 : c12 * base2 - twoCharBias + BASE91_INVERSE[input.charCodeAt(pos++)];
    };
    const dict2AtomCount = atomCount - dict1AtomCount;
    const slotCount = atomCount + ngramCount;
    const single = new Int32Array(slotCount);
    single.fill(-1, dict1AtomCount, dictSize);
    single.fill(-1, dictSize + dict2AtomCount, slotCount);
    const start = new Int32Array(slotCount);
    const length = new Int32Array(slotCount);
    function decodeDelta(count, off) {
      let previous = 0;
      let slot = off;
      const end = off + count;
      while (slot < end) {
        const code2 = BASE91_INVERSE[input.charCodeAt(pos++)];
        if (code2 < 89) {
          previous += code2;
          single[slot++] = previous;
        } else if (code2 === 89) {
          let runLength = BASE91_INVERSE[input.charCodeAt(pos++)] + 2;
          while (runLength--)
            single[slot++] = ++previous;
        } else {
          const next = BASE91_INVERSE[input.charCodeAt(pos++)];
          previous += 89 + // eslint-disable-next-line unicorn/prefer-minimal-ternary -- branches read a different number of side-effecting input bytes
          (next < 90 ? next * base2 + BASE91_INVERSE[input.charCodeAt(pos++)] : BASE91_INVERSE[input.charCodeAt(pos++)] * 8281 + BASE91_INVERSE[input.charCodeAt(pos++)] * base2 + BASE91_INVERSE[input.charCodeAt(pos++)]);
          single[slot++] = previous;
        }
      }
    }
    decodeDelta(dict1AtomCount, 0);
    decodeDelta(dict2AtomCount, dictSize);
    const references = new Int32Array(ngramCount * 2);
    let poolSize = 0;
    let ngramIndex = 0;
    function readNgramReferences(count, startSlot) {
      for (let index = 0; index < count; index++) {
        const slot = startSlot + index;
        const a = readSlotCode();
        const b = readSlotCode();
        references[ngramIndex * 2] = a;
        references[ngramIndex * 2 + 1] = b;
        ngramIndex += 1;
        start[slot] = poolSize;
        const entryLength = (single[a] < 0 ? length[a] : 1) + (single[b] < 0 ? length[b] : 1);
        length[slot] = entryLength;
        poolSize += entryLength;
      }
    }
    readNgramReferences(ngramCount - dictSize + dict1AtomCount, dictSize + dict2AtomCount);
    readNgramReferences(dictSize - dict1AtomCount, dict1AtomCount);
    const pool = new Uint16Array(poolSize);
    let write = 0;
    for (let index = 0; index < ngramIndex; index++) {
      for (let half = 0; half < 2; half++) {
        const source = references[index * 2 + half];
        const value = single[source];
        if (value < 0) {
          let read = start[source];
          const readEnd = read + length[source];
          while (read < readEnd)
            pool[write++] = pool[read++];
        } else {
          pool[write++] = value;
        }
      }
    }
    const out = new Uint16Array(resultLength);
    let outIndex = 0;
    while (pos < inputLength) {
      let slot = BASE91_INVERSE[input.charCodeAt(pos++)];
      if (slot >= dictSize) {
        slot = slot * base2 - twoCharBias + BASE91_INVERSE[input.charCodeAt(pos++)];
      }
      const value = single[slot];
      if (value < 0) {
        let read = start[slot];
        const readEnd = read + length[slot];
        while (read < readEnd)
          out[outIndex++] = pool[read++];
      } else {
        out[outIndex++] = value;
      }
    }
    return out;
  }

  // ../../workspace-sdd/agenthub-desktop/node_modules/entities/dist/generated/decode-data-html.js
  var htmlDecodeTree = /* @__PURE__ */ decodeTrieDict("!}.&u%}'&}*'~!6*)%&,~!J~!J~%L~y<~!R,~~%Lu~~#GD~~#|)1#%}^%}2%+#.##%##%}&%##%'#%##&%#%#'%#&#%#&#'#%%#&#%##%#)%''%&%#%#'%#%%#%%}%%%#%#&(23#%%#&-%0%('1#(##%#'##+%'*.:1}#%#6-+(%'%%#%%%}#L'2351&('%}&/N'(0(/*-%(%%}#'+&T%7.2}#&%&#%#36/5##%&%%#&#%%#))2%%##%&&'0~!#*+&'%1~!%).'3q?&%'1~!.##%6(~!+%%%(Gw'rT~!E#<nA%#jZ~!H%(~!42##~!*31&~!G%U~#)5~#`3~!J~!Z~%]~%Y~%C~!q~!u~#kz~%#~!6'~!D~!U~!?~#T~!c%~!G#'~%7|~!G~!J~!G&~#pb~(Df}#%}*&}#%##%##%##&#-}&'#'&%#.++}%mI,#,@&(}*%}*'%&##&#%##%}&0}#.},U},%}+%}&%}#%##&}B%(}(%}+%)})%##%#&}&%##%&}<%}>%#%&}*%}(%}9%}/%})%}*%}*%}?&}&%}3%}&*#%})%#%#)}#&#-#+*%E%%'%'#%}#*V##&##I}#&&##%&%#&&Qf%%))w/0+&%#(#.%-''''++++7}>%4'',##1,#%#&%##&#'##&#*#9)%&%}#*}%,#+P(%A&%#'&##wSD',9E00#y#@}(+}&%&>~!#~!X}#*}(&&}(&}(,%}%&#+&}#&}I%#%}%)#(},'%#*}4%%#%}(''}#/##(##),%-##%%)#&}(.}&%#&}%%}*&#%},&&}&%}#%*'#%})%}D&}&%}-&}6&#&}-,%}#%})-(~+`~,=?~I9'9%~!,#%})%})%}@%}?%}(~!?~#<~#pP~#BG~#=1#%K+~#?#~%;)~#A~#mF1~#A'~'X%'~#lR~#N~'N~#r~#m#-~#i'?%#'%~#B%##%,%#~#_%#0%~#]732~,w~2+#:&#%&'0%&>%}#>##F+)#%&&#(+_}4&}-%}(&}@&}O7Fdf0@+/v4}&WU##&/0#&'('B#%}.%}'+#%}#%%&#&%#%##+#&#)#6#'#.},%}c%},%#%##%&#&%#&~#>'*-.%##%##%}#%%}%'~#)D1}#%*&~#_%%'(~#S2%'.}#~#=##*'*-%}&'%'##&&~'E%.#&~#M4}%%##&'%#~#O1##%&#'+~#<B%##%%'%+~#;#@%}#&%#&&%#(~#H1}'%'##&&~#?A}&'~#D#%32}'&&&&~#[}'(#%}'~#;C})&}%%#%~#=&%,3}%'(#%%~#^'#&&)#%'~#Y%-~#d-%'~#^%%&#&&&}#~#b~2t*&'~&(~&@~0%~e~3}%*''0})&}+~!9##-}#%-hD*)1fC#%/&/fB#40~!+#)*4~!+~!K'&:~!/*7~!.#~!H~!L':~%x&~!H#~!*~%1~!I#~!+A~#p'~!F~~#-#~,,(~.Z~!V~%;'B'mq-W~!N~%I%#&&#&}#%},%%}'%}+X#%}#&}(%}'%}<%}#%}%%'}'%}:~![)9@~%>~#UA%-%##&~!C%~!-.9:~!1~!-^2/:a~!y,D*J#-5)/4~%23,~#G~!L1~!0X3`~!2+~!!0-~&E~!W~!o,>Y&]~%cZx_&~#O*9#A#'#+I'%#)~!0B*-5A+-((F&*M#)(-7-5+'-3a5Vi~!Y~!?+[)%3),ERHm~!+:D,VG.+)?fB%%*(%)'(#&80%1'8`K8?`+'Z#&O&'H5#*9)A%%5&3))0%39+.*7#()&&*=4@**L)<'_&*+..;(#*+)./&0#3)%')-8(4ixD(&.}%,('aI:,)%,k2231T)I'#/-W7,/'Q#.'Y24+h')37</31&83##&0#),H(?'&?/1##%#&&#%''-%&&&#(&''&#.-'%#%%(,')*'&#&#'##%(%(#%('#&##%%%%('%#%#%%#%#&%##h>w+v<ayvyvcg.uuhKr}g/v|g>u9i[~>g5uI~=RvdwEg;v/g;uk!!TTSx]@RT!U!#!@VBRUU!'UTe-d0c`e&gSdicedFcrdTaqb.kYcAohdYd@a3e+d}dMdtd.aJ#bqcK`dle/e.e'dwdPdodddjbEb}ogd^ofdpduc6j?l%d{drdqc)d7bacOdQ%T#Y)X.sR[yH>6Vyv3[xwLu>vo'!*.[yBacahoj>6Rew3[xqdZa#!a&#^(X-[yG>6Vyu3[xvg3sEr|g.u/Ri9db0T#^(Xa)!-[y;>6Vylg4wKs{JwNZt3@3r=c4Z([xlg;wKt!cpq's@v7A'*a(a+!-a#[y<3Dt?3Dt'>6Vym3[xmg9rxsNJwLZt4~?r?db1T#`-!(Xa,!0[yS>6Vz%NuQs.g4wKtnJwNZtS@3r>c4Z([y%g;wKtrdga8!a(!#&T*Y-Xa#!a0<or[yc3Dtq>6Vz43[y3JwNZtf@3s!Ju}!%Dti:pm3c_%X#tjB5pkd6q!r]u?voC'*-a.a2!0a&a+[yI3DtI3Ds~3DtH>6Vyw3[xx;:s#~<5pKJwNZtE@3r~d`a)!a2T#a.(!+U.X1[yT3Dt`3Dtv>6Vz&3[y&g9rxwzcxstPu.<rAJwLZtT~?r@dZa%!a.&^*Za(/Reu[ya>6Vz23[y1g3sEr}wkg{NuQRg{ci(U#5@b`~,cg#U(2WnH5wugcRh7dX#T(Y,a'Ta!!a,[yZ<]mj>6Vz,3[y+Pv#5ReZKu+=,%!H}7ABwkaS?Rh:BcW(X#<]mrj:ubv/ARekdg%!(!a.*Ta(Y.X1!#sP>Rl*Dt6[y>>6Vyo3Wf*jOvuumvuRgRJuq*!:9<B@bX~3jVv&v@s@5Re[d/rQt{uAvo&a&a*)a2!,0Wf!3Dt0=Bs'>6Re}3[xy~<5s%JwJZt1~Gs)c;&!#2sJkNuXvzq7rxu,Re8dka4!a8(aEZ+a@Y.X1Xa)[yd=Bs(3DtP>6Vz53[y4cX#X&Re:avRe9~<5s&JwJZtQ~Gs*i^rzvdRg+Jv{%!2sbB@bX}kdga,!Za?&^*T1/!a'Dt+[y6>6Vyf3Wf%g/u;s4hGu6?Rh-JvZ,!c%#&RoX54Rivj7uyvf8RgTKvZB%*!2sGh<vu5Rgq<=C::9bb~#dZ#T&Ta6Y.X*Dt>[y93Wf)coZ(T,6VyifluvRgC@95@B@bX~/hFu34cC#T,k/unq8w8Q5RkUklwQuzunq8w8Q5Rk8d/rJu?v8w9)-&!a0a;a&aIWejg3sEr/h1s<DtDJvyZqY5aws3Jvy!&Wei~Hr1:au5@Bag>23E~5c:Z&bX};kKv?w&unuVu5Rjc;>bs)#~@:Rh.=ay<a]C;b`}Vd6s/t{uAvoaxa()!a,a7%-a#a2Dt,[yF2Wo[>6Vyt3[xuNuPRi&NuPwpi#RoWh?vf8Ri%Jv]!%Ri:KvxD!.'2WeAjZu`q9rxu,Re7woeAg-unLq(qA_/*2Wg_g3u5q^9:4E}/jTrxrzv=Wkkd~0UX#^^Xa-a1a5T&a=U1a'*aEa]!a*aPaA-adok[y54Rn>;:p3~Dp5g9rpsFNvZqjg3uJp4~<5p0Pw;5qlJwNZt*@3p1Pw:5p/Ou!5p2JvG'!6Vye=<qnJvh_[xhg3v,Rh3kOwOw-sDuev/Re^dha[a%!%!a+#Ta7)-5TaCaO!aka!a)sf[yb2>Rl!9ARiq5E}Qg=ucRkBE|oJrJ_@Wk~@Wk{JrJ_@Wk|@WkyJrJ_@Wk}@WkzJvO_[y2g-vMRmiKuYC!)&>Ri;>Ri<@3RkNc](X#@9Rk=g5vuRmhKvDB!+'=]meg3u4Rmgd)#Y'Vz3CARmfd`a+!%T'!+#Ta1Ta6TaM-sTDt9[yA9sYd'%Y#s[[xpj:ueunaXRgEjRq,v-vuqdd2'`#6Rev<32@5>:2<E}5xIo9a*X#Y(;5RePJvD_g>vyRgNj8w)v8<wggs:RgXiZt|vjx,hSq3ah!-(~@:Ro/Ou!5RhWj^v(pyw8unRhUdx-UY#^Ua.a3a70!)%UX1TaDa)'omRiRRhE[y:3Dsz=Br,>6Vyj3[xkg6ruwjcqsrPw;5r*Ku]D'Zt-@3r(~?r.i[vwv]dU1a--U#`a4(g/vsRhPOu!5RhLj:rmu9Wo!~@:wdh@g/vsRiTjXuvvNr}:RhBj^v(pyw8unRn]dz1UYa'a+^Y(!aETZalaRY.Ta?a4[yDJw1!#qLsW>6Vyrfzq-pLflpwRe|Js>%!Dt@3Dt&Jvy_[xs~HrnjMuwpsw'RecKu+D#'!t<~Grl~?rjg5u-x,gwp{ah!-(~@:Rg~Ou!5Rh'jXuvvNr}:Rh#cW#X/c;&!#2sLi[v7u7RgpJv)(!iLrxu,Re6j7v@s@5Se[e7d`aW!Za(a`T.a#!a3!&aDa-!9)Dt_=6s+3[x~~DR|h~DS6avhGun5RkZj3w)v-]mkKunB!&*]kb97R|i<ARk<c:Z(6Vy}Juh'!wziMRoS:F|vkLuauJv5vtvQRh1d='T+Y#VyO~DR|jcF#T'7R|g97R|kJv3'!ay<Rj,Jvh&!:ReXcsa6*a+#a#_aIRf9aLRf?c,Z&Rf5Rf7c.Z&Rf;Rf>cQ#%T'p-Rf8Rf=ct#%'(*!,p,Rf4p+Rf6Rf:Rf<d~'Ua%U*^UYa(!a,-!#a4YaTalaEX0a8a<Weo3Dt/3Dsx=Br93Wen~Dr;~<5p<JwNZt2@3p=Pw:5p;Ou!5r3c7&!#:p>3Ds}KvGB)_6Vyk2sM=<r7x'eovA(!hFu1ARf}cV#X&@r5j6rvwQa^Rf3c=Za'wkghJv__g;unRggA53B9=b^}%j6uduo5Jq;!(hIv%2Re`Ou4ARe_e%a#^^^Xa&!a*a2!&a6YaP!*ad!#a:aE/5Rn?[y@>6Vyp;:pE~DrY~<5pBJwNZt8@3pCh=rt3rWPw:5pAJup_[xoNuPpF9c!#'45pD5ARn)d8#X'X*3@rU72s]h>v<<sSjJpqvewOJq/(!hNw'5ReBk0s2u3w/w'5ReE5@Jq.!a+JQ!&WeU23d(#Y&RjG5]jBk!u7w&u0udARjEe#+^^^Ub#!a2/a`Z(agT1!a-a;|@TaG!aS[yV=Re~fow'RguNuPRe?bz#'>RoUWeL>:Cbb|?JwPZtVg6ruRmzJvD'!6Vz(g/vmRh~Jvy_[y(g9voRgyx*cy(#2>Ri2B9b]~9kIw9u7rluJu3Rg]dI#a%UY'@=p%CAx.gQZ&RhwwygtRm{x5g_Z'+ABqR9Woa=Bp&dV#^*Xa'!&@o{g4v]Rk;Jv{!%Rk[wkkiA5RkiwwfUB=x,fUuqC&*!>RfTg8v0RfV~ARfSd;rJsAuAv9wR'ae+/aO!a@aza/a#[yQ@Wg!2Wemg3sEr0JvB_g>uvReWg2v+Re=KupB_+[y!2AbY~-~Hr2AJwD!(h<~El>h<~El?Kun@+_:9b`}Kg-v/Ri3g;vtwyk_9]k_d=&T#*U.6qh@Ab`|K9:H|CJv[!&3Dtex'fDwC%!Rf[9WlMd[(^X,!a%Z06Vz!@WgBg=v~Rgvg,QRe@awd,#Y+jTv|Q~EfWj]uNr|~FRfXdy#Y&^Ua%!aO.!(a)Ua;=!a@aKap!a-,a!Ta]a[rSa]p?[y82sK=Bq~;:p:~<5p8Pw:5p7d'#Y'Wf(;RnRi[u4w&RgJJvG'!6Vyh=<r#ijuuv/sIKuYD'ZtG@3p9~Gr&d2#`(g<vtRgFj`u5w&rqpxRf2CJuY!+:wfnTOu!5Rg}jNs1ucv&RfwJvA!&3@q|BDcC#T,k/unq8w8Q5RkTklwQuzunq8w8Q5Rk9dga#!a'!a=#a0!:+Tb*b@aO.a4!aba8aFJv^}?!VyR~Dr<g;u%Rn.~<5p[x'e`wNZtR@3p]Pw:5pZhNvjBp.woe_g5u-r4JwF!%DtO3:ooc7&!#:p^3DtpLuGw(!+%)Dtk6Vz#2sd=<r8d'#Y([y#<x3gJt`w@!)%}MRiowzikRij=]ilxAf3,U(#B2Rf#g0v-Rm[ck{`U#]giKv3>)!&6Ri154s,KuGB_%@r68r:dJ|t`#X(9<E|u2@H|rx3gJu?w'!+'1Nu7Reg4=H~+9<wxgY95Rm]xLggZ-`(X}U2:Ri4h<uOawRmsJv__5@bb{jbV~3dka#a'a]!,#a+U=a>b6a3b%!/aKa/)!arwve^VyJ;:pR~DpTg3uJpS~<5pOPw;5qmPw:5pNOu!5pQJvG'!6Vyx=<qoJvA!{~Jup!%@qk7Rn/KvyD!}''[xz;>wkh'?Rh,x8gyt`w5D!&),(SgyccRgztJ@3pPB5p#d'(Y#<]mmifubw&RgoJvE&!82s^JvF&!8Rf,ADb]~;x=h'rNu]vK!,%'*0RnORh)4Rh*AqQg-vaRnNg;wHwkh'ba~4cE#Ta*x3gctyw@'!+%RnFRnD<4Rn@hFvK5RnCxWg[#`&a0Ua()`1Rm75Rg[c]%X#qi8Rg^NvdRj>BwzgZauwji7Rm6A4wgg]d1#&(*,.0a#Rm;Rm<Rm=Rm>Rm?Rm@RmARmBe%#^^^Xaea?aC/b+(,!a+a#!a/!>a&Ta<aKbD!2wphBRnk[yPw}hE|.=Br-3Dtm>6Vy~g6urRf.x,hPrNav!%'RnqRo%Ro#Nu;q[Pw;5r+JwNZtM@3r)d'#Y'Weh;xChL#`&RnmRnoKu}>%(!Rne~Bs-;2wjcussJv+'!aYSO}6@B<5?ba~8LrNvj!.%*ROwungw~ng~:9;Ri^>wtnig;wHRnixDh@|(UZ.x1h@|)!#:2<H|*xHn]#-UX'3Ro)z=iT}6ARns=Bwsn_wpnaRncw]aR(#UXa&Ua*a/=]iPd'#Y&Ro'WnXf{QRm2hNvj]nZd`'T~&1`{|`#9b]{}c:'!#Wl{>@=be}]?cl{{U#:5Abb}Jds#^YaF!a*b4a#a3aPa>&Tb!bH!*a_!Eau?/a&RjY<]gj>6Vz*;:pe~DrZg,QRj1JwNZtX@wihspcJvZ&!VyX9WmOJu|!|N2WmHJvh&!]ht~Bpbcn&T(!#RmQ<s7Nu;padH#X'`+WmJ@>RmKCARhnKup=!)&Wf+:RhqNuPpf9c!#'45pd5AwghpARn(Ls@w!%,)!RmP@Wfe<E|IJva!&WmNg8vsRmLd`*.`#Y'Xa!axRn*]hrA8Rhug5s@rXg8u!RmMd8#X'X*3@rV72smdI*#UY&RmICARho~GsgxVgd)Ta'U-Y&Xa!T#RnEWnA@Wffg1uDRi0hFvK5RnBxGnG&#`%owp)@wsf+bX}Ze-*1!a*^^^Ua|!#a.aq&Ya2!a>.a6!a:aO`aJDtL[y`@Wg#>6Vz12@wzoYRoZNuPRi!NuPRhzg=ucRi,@=b`{Yg=ucRi-ACJvB!&Sh[ebSh]ebi`wUuFRm4Jw2_[y0JvB!.<Ju(!&SoG}6Shd}6<Ju(!&SoH}6She}6Kur@._g5vHRieJvx!{L2G{Kx6gd'T#?Rh82Wi5cZ#X(g1w)Rm5dW-Y(Ta#!a)!#aYa=wnfE=su2>>bU{0j9udv:<svj8uQv-7RgHdE%#^'sq9sp=>Bb_{TJv`!&g/r|snj6v(us5d,#Y(56H}[978H}]Jw5!&g1rushJvB!+j;v{u5?zDhd}6}bj;v{u5?zDhe}6}ce*#`(^^^a[aea!=!a6a*aoXb1a.!aAbL!b>,b'aL!aV@Wf|2Wlg3[y/JwNZt^@3piPw:5pgJunZou3@rsJva&!Vy_g<v~Rm#JvG'!6Vz0=<r{Ju{%!:pj@WfsiXuJu3Rm:JvZ&!WfA~Bph@c4Z&Dtwax5rubx(#:awRk1@d,#Y&RfjRfid1#,Y(@Wfp2Wlrg5s@ryKu[@!,'=]ig9wlk?Rk>g5u-rqJvy'!@9RkQcH(T#=>Ri~@<wkj(Wj(KuZB*!&<7rw@9RkRcH(T#=>Ri}@<wkj)Wj)dg(Ta2Xa9X#`-!a*CARhg@@=I}d9x;c~#X%so=<sj>2@@=aybb}XjWv0Q~EfEj3vLv;<d,#Y(56H}`978H}_dgaPaFa'a/!#a3Y0a_a;a|!1(a7-[yE3[xt;:pJNvZrrg3uJrvJwNZt=@3pIh=rt3rxPw:5pGOu!5rpJvG'!6Vys=<rz@c4Z&Dt(ax5rtJvZ!&~BpH@wsfNg-vaRlNci*U#=<wei<F}a5@Jq.!a*JQ!%@qZ23d(#Y&RjH5]jCk!u7w&u0udARjFd/prq=tyvpaEa(a:.!a1aZ(@@=I}:9wpd%=<sX55w_h}@@=I{t=ay<aU@@=I}T=ay<2@@=I})?C9:9au@9Cb]}DP~=x-fAZ(2Wl1=ay<aU@@=I}>5@d##Y+jTv|vV~EfFj]uNpn~FRfGdgaK!Z2&!a8a-Tb({E!acTbM*!a(DtY[yYd'%Y#sl[y*hHvh>Re5x2c{Z}.j4uCvcawRiMd+#X+_x&d!},<5RkX;2Hzw@x,gavfB-!{CcF&T#Roe;RodwWbBg5urRgaKvHC*_6Vz+<4opieuew&Rmq@d]&Y)X,T#X0Rh}<BqP=4qS9:ReMg/ujReNJw0!/<Jui%!bd{kawwnemRelAxUa?a3#*.&UX(Ya+a/RhvRnQ<o}9Wmtd-#Y&RgSRmw9;Rmxay=Rmyg-vaRmuxEhSrNu,v-voC!%(aR.a(a7+1Ro1>Ro5CE{A9b]{@;5x#eO{:g;urRi+KrNA!%(Ro3>Ro79;Ri_Ku@>{;&!x%gX|{KunA_+g5QRj/g3u5Rj#g>uERj%wio/xRhS&!,!#^1U}wba{8>>@=be}qC@:D5ba{7Ku+A&!}x?ba}t>>@=be}se(aA^^^Uat!b0#{pa+awUazbGa#aLb9bgaWac'a5TbS=Br!d1#`%scp_Jvl!#rT>Re0JvX&!VyN=H{Fcm#U&:pY=ReaJv2&!]h0=]nUJvG'!6Vy|=<r%JrM_=]h2@Wlud'#)U'Wf'b]{i=]h/Jvh!&~BpWg=v]RnMx+ny#'Nu;pVwjnu=]nwxJnx,T#`&Reqwjnt=]nvieu9vrRjLLuYwP(#+!th@wih5pX~Gr'g5v/Rh4KunA'!-CARnP@wwiN:Rm_9x'cvw>!|l=<saKvAA!0&3@q}>w^e1bp#&Re2Re3BDx7gH#T|f5H|eKuZ>!%(:qNAH{]Jv6!+3B2B9=b^{X<5<B92:E{ZLvhwA(a;a%!igQuyRmad+#Y}m@3Rh5d8#X'X*:AqUAHzmaxwbh<aXRnVcF}RT#Nw&cj#U(BWnug/vsRntdka)(a3+.Zb7aYYan1!bVa@Xa}[y^@b[{G=H{+hFu73Rj&Pv#5ReQcK%T#sig1v{Rj'Ku+D#'!t]~Grm~?rkKuMB!01d5#`'Vy.ta3Dtu~Hroc8#'{^45s85AwZbP&!#Rn!wghxWn#KvEA!)&2RlA2RlBx:h|#(T,=]j09Wobz>x]z/@awRoTd+#Y(az]hFhCrm4d,#Y+jTv|Q~EfMj]uNr|~FRfOdCa!Xa9_X#@<plJvf!%b`{(9;Rgwc;.!#2x7cw#T|UDb]|T5Ju={(!=@E{&Jv)&!Ab`{'awJvf!~*>>@=be{#KuY>!+&4Ezyi[ugv&RjIdea+T)#UXa&T-T&a!Rh9auRmW=]kLg5vuRn+g3u4Rn-Ow6ARn,hHus5xNk?#UX(U~)/g8v0RkD~AwkkF?Ri.OuNBwkkA?Ri/d|a2`a*^UYa.!aBTZaTa'Xa;!(!2!-a#b2[yC>6Vyq3[xr2Wi?g1rusVh%s?DtF~<5rbJs;%!DtBfswKtCj[uvuSsEu3RgVx3o:u+wN'*Zt;@3rd~Grh~?rfg8w)Lq)qE&-a%!>bI|`jWv0vV~EfCjTv|vV~Ef@j]uNpn~FRfBcK#T']gWNu7x,k7q4ai(0!hHv8<RhmkMu9vrsBuev/RhlCJvB!,g<v{wchh~@:Rhji[vrv{wchi~@:RhkdS&a5UY#Ta!RgPwwiI5BwciI~@:Rh`x'iJvj'!5]iJPu8Bwch]~@:Rhach)U#h3rp]gLh@t|Ax,hTq3ah!-(~@:Ro0Ou!5RhXj^v(pyw8unRhVd|)`,^UYas!a?/a2Z'a^Ta{Tb7Ta(a#!a,Wf&9sZ3DtAadamov=Bqt3[xig8vsRm~>waiL2b`{QJv*_Ouv2qgj<v]v2BqfdR'X*X#Y-@3qr~Gqv~?p6hHv-]glPup5Lq+q?_%*b_{qF{n9b^{rOu4ARhpKvCD!+&~Bqp:5Dbb}nwoiKl&unuTuBv]v+ueunaXRf0=Jvh!0nKufu8v1w&w7q%w&uHrz:Rgnj5w,uxDJq/(!hNw'5ReCk0s2u3w/w'5ReFd>Za&!*UaA=<wkgsRnSJv^!%Refifw3vyRgOKu_B'!,<]gkiiu:w&Rh<=C@a^<B57@2F{[<B5@aW:=3away9A5aW=<B=C@a^<B57@2F{Ie-#`(^^^bCara.b8aza6!/bZ,!adTbnTbOb+aFaS!aAT9@Wf~2Wli3Dtl2@d,#Y&RfnRfmJwJZtN~GqyJva&!VyMg<v~Rm%iXuJu3Rm9Jv[_=]ih9wlkDRkCd1#`(@Wg>2Wls3cH#T(@<Rj*=>Ri|b~'#23s9h<~El.d'#Y&Dtxi^rzvdRl#d*#U%(o|B2s`hJwSaxRmDKv4B&!1:Rmdd5#`'Vx}to~Hq{x'f1v3(!BA5ba|bJv_&!Wfug1v]ReIdO+U/Y#&G}-8wze=Rh{g1v]ReHg/uQRf/by#)ibQwERl/cH#T(@<Rj+=>Ri{cNu+vlax-!(#a0qa9<Rii2;;bU{H;x<i=&X#Rk`<4wwi=C9H~8xAI(Y#<azRi@45wXI<B9;5bb~7dL(X#Xa(+!aL6Vy{g5QqOau:5au2@ay547EzbxOcU(UX-T#Ta#:Cbb|A?wjh/b_|SOw6ARgtihr}u7Rhy<d1#T)X1@@=I|~=ay<2@@=aybb}Sj3vLv;<d,#Y(56H}A978H}@dGpvs@uAu`vcw9*!aFa+ai%(b!aXa8.a?a[ozWey=sU2@G}Nch&U#Rf_WexKu+D#'!t:~Gr`~?r^j]uNr|~FRg*j^psurwJt|RmcKv)@&!)7Rkv~Br[@wxfO:Rl3co#U'6Rezj_q#vIuavjRltwzeyh@vr5JqD0!>aY?C9:9au@9Cb]}9cl#U*5;5<H||jbuus1ucv&Rfvg1v~d/pppzqFr^a--a~!aMat1(hFv;Wiz@@=Izoj5uuv-7Rix~Cw`fk2WlVcZ#X,k)u3vWs@u2]ktg;wEx'fBq(_2Wg/jTv|vV~EfoJv]!15x'hzqG!(P~EfU~CRl_j6v(us5x4i-#T(2WmZ?C2F|d>Kq<aj1!*jTqIsBv=Wl`~Cw`fi2WlWj`v0u*~>RlR=c>Z,k#u3vWs@u2]kr<c1Z+jTqIsBv=Wla~Cw`fm2WlXdmb3!a{(arZa`bkTa%TbQTa-a9+c'!aM!/[yL=Bqug.w'RifhFvyDRj.g>vgwyk^9]k^Jv3_@WfbAARkhJw2_[x|JvB_wkoIRoKwkoJRoLd'(Y#<]gm=<9<H|yd'%_X#skDtb3awwqkgNulRkgdB#^',9:p'hJwSaxRmEBwVb8@4=H|qLu+w50&!)@3qs~?pU>Awwn;;Rn=c:Z'ARn<=<qwKvC@!/&~BqqJv6!&]eVb^z^xRge'/a%+^`#Sge}6<4Rn3=]n0Pw2>Rn8Jw0!&>Rn:>Rn6cY#a7+!a&=<wkaNw~h3z_c5Z{=wjh#=]nLKv^D!&)Vyz=bW|swYb<WetcG#T(2wxa@qVx@gD#Y&b^|V5JwG&!5bb|pg/w&RgD@x=kHs=uAvn!a%%/'+RmSRh694Ro`g-vaRmRhHv-]mlxCcS#`&ba~.5cD#Ta)P~=d,#Y(56H{>978H{Dd_#{2^Y%_+qbbb{6g3sERhsbU{?dfa.,`a(Xa<!aiX#(55RiG54RiHcI#T'WiU3RiVNvdwtfcRlKNvdd,#Y&RlHRlExQgf.1*^T'X#Sgf}6Wn4=]hfPrk>Rn7Jw0!&>Rn5>Rn9Lunw?&a2!,5<oq@@wqfdRlJj5Q~=d,#Y(~ARfcOuN]fdDKw;ay(}i!547E}j?cI#T(@5bV}iCbV}hdv(^^Tb?a40,b##Tbo!a*bR!a<b|a/!aKai!aU[yK=]o^g:v>ReGJwPZtK<7Rh+h<~El,Pv#5ReR@awwxjCg,ulRjDJv6&!]j!z?aQeeg>w=Sh<eeJw;!&axEzOg,Qosc!#*:wkeJ]eJ>x'h-u(!%Ro.w~h.zPdNZ(X,Ya![x{;9ReY;wkgxRiF:x?ap#Y&RmUg<s2Rkod]+UY0TZ'!a&A9sw<=bczLNvuw{gqzNhJwSaxRmCKuLay!#&s_Rf-55b^{uJvZa!!c%#(55Ri654wmiu5RiuawLu,vp!+}^%b_}Y9;wkgxba}o>A9:=b^}zKuh=a''!3awRk3c*'!#aHRk6c+Z&Rk5Rk4Jv)&!awRjSawd9*`#0?C2@EzMj8u<uJ5RmbjQrquJu3x,k>uq@_+=ayb^|W~ARkEOuN]k@7dhzV^X/X&a-#zRzSb`zXcJzTT#2WkVKvDBzW!%FzY9;5bbzWjQrquJu3Jw3%!b`zU=ayb^zQd:#X(T-a!6Vyywxh}=b]{Jg=u1RiAdGp~qHtzv!w(wA+a+a;<!aJaYai'anasb(=azRmV:Cbb{MLq2vb!%')RjuRjrRjtRjqx3jnqCw3!%')Rk(Rk+Rk&Rk)Lq2vb!%')Rj{RjxRjzRjwLq2vb!%')RjsRjpRjfRjex3jcqCw3!%')Rk'Rk*RjkRjl9<CbbzfOu4ARhxLq2vb!%')RjyRjvRjhRjgx=joq*uKvb!%')+-Rk.Rk%Rj~Rk-Rk#Rj}x=jdq*uKvb!%')+-Rk,Rk!Rj|RjmRjjRjidAq&qKs@uAv8Aa.'*-a@a&0!aM@a5[y73Dsy3Ds|3Dt):wxgI2sHJwJZt.~Gqxwsf0ikrzt}Rl0Jvy_[xj~HqzKv_A|D!&WfP8axRoVcf,U#k(v]v+ueunaXRf1Ju}'!g8u#Ri=jQw!sCunLprq>!,')~<5qeGzq9F{W=c##%s5au:5aU3CBE|;d4#X(D!a&6Vygx(b;#(=]ed?C2F{N<capoq2r[a&!aPa9,'Pw;5s:@@=I|,55w_h|@@=IzcP~=x'fCqB_2Wl2>aU@@=I|1OuNBc1Z+jTqIsBv=Wlc~Cw`fl2WlZ~AcTa%!Z+jTqIsBv=Wlb~Cw`fh2WlYk+uNqJsBv=WlSg,u3dca3#UXaMYa)TaB-=cM|7T#<bI}l5@B932:aV2G{BOuNBJq:|M!5Ezt=<B=C@a^<B57@2F{v>cB{/T#=ay<bI{3Jv6!a.6BKq0ah&+!5E}HP~Ef{978BaU@@=Iza<7d#.Y#978BaU@@=IzH~AJq0!(@@=IzG978BaU@@=IzFe,aU*Y&^^^bvJb,b:bFad!a,c2Ta>aL.bo6!a#CbTa'T#Re{2Wlh2@G{yg6t~Ro_NvdRfticuRQRllJv3&!x&c|zs@Jw3!%RflwpfkRlpKuL;%(!Re<@G|C2GzdhIvuBwgjAg-u0RjAKQB%!(GzZ@G|5NuuRl7d='T+Y#Vy[g<v~Rm!==G|>JvA!)@wma=]m1ifuaw&RmnLs@vT'!|/+[y,g:v>ReTJw1!#qX=x!eC{bLu+wT&)ZtZauq_~Graci&U#F|89:r_Lupvq!.)&2RlG8RfaC=x!eF{_h?rpWlmd&'!#X|&]k::xJey#`'T|+<E|&2@H|%dE#(^,g;u.RiEg6vjRiC9xCkA{O|zY#g=ucRmXKs0@!&*@G|m@awRknJuh!,3d(}gY}eJvj!%Rm):Jw3!%Rm+Rm-Ls0w(&!a(a#@b[|6cZ#X'7RkxWgAOu4ARn'dH'U#Y*Vz-Wm'CARm}d]*#a%^a*T'aK!a<9bV{PC=p*Jw4!&SgxcbB5r]idw(wBRmF7xFkt#&`(Rm/Rm8E|!JuY_9:Rl5=wrgr2:bbxd@xXfB(a*#T+!.X0X1Ta/a'T&RlDRfL>RlyARl9b[z[>RfZ:RlL:RfRwlg/ARl;9;RlxKv,A/!%7s69<74=BA5ba{-8Bde#`a<XaKYa1,a'P~=wxfB2bZ}}?C972@@=I}r8@55B9;5bb}G978B2@@=aybb}3j3vLv;<Jw3&!>Rfk=ayb^}4~Ad1#`*@@=aybb{w2@>==<bbz]dx+UY#^UaF!a9!bB'Ya1.!ajXa#%olRhD[y=3Dt#Ov5BrHKuMB%!(Rf^Wep~HrJwkiQjKr|~FRg)Ku+D#'!t5~GrF~?rDdV)UY,Z/_7RkuG{<~BrBg,rlsO:235B@bX}|d?a1!#`(6Vyn5@d##Y+jTv|vV~EfIj]uNpn~FRfH7Lq2vb1!a9-978BaU@@=Iz9978BbU}#~AJq0!(@@=Iz8978BaU@@=Iz7~AJQ|}!978BbU}!JvkaK!AdUa21-U#`a+(g/vsRn~Ou!5RPj:rmu9WhOjXuvvNr}:RhAj^v(pyw8unRn[kPr}p|u7vwv]RiSBd;pppzq@qHQa?(b.!a.a`@.|xa(hFv;Wiyj5uuv-7Riw~Cw`fg2WlU978BbU|wOuNBJqG!(P~EfD~CRlQcZ#X,k)u3vWs@u2]ksg;wEx'f@q1_2Wg.j]uNpn~FRfqJv]!15x'h{qG!(@@=IzK~CRl^j6v(us5x4i,#T(2WmY?C2F{1>Kq<aj1!*jTqIsBv=Wld~Cw`fj2Wl[j`v0u*~>RlT=c>Z,k#u3vWs@u2]kq<c1Z+jTqIsBv=Wle~Cw`fn2Wl]dn1#c(a(b^a2!b/bAT(bj!aDa7bu,a_a{c0!2T0g:v>ReD2@G{42@G{5~DpM~<5rc=Bx6i>{RT#RnI@zCx]y]z:2Jv[!zr5Awyk]9]k]dD(Y+X#6Vz.g=wKtgwhaCwgmTWj2Lu,w%_+/[y-B;b^xeg3u3Rj-2@bX{*KrJ<!+'@Wg(g?QRlC@Jv`!%b[zIwsfII}8JQ_@w|kW|=Jv(%!AqcOuNBJvEzh!bYzjLs@wP#(0!oy@>RkdJwMZtc3Dtd@BcG#T'9bWxg2@2Fznd*#Y+;2x'c}w<zizixNgwa#Z'U+!/!a'!a+w~g~z6wcn{Rn}wcnzRn|5Rh%=]nJg5vuRmvNvdRlvcprJu}w*az*a#!%.a.'Bot9qT]kj@Wg'ay2Gzv@Jv`!%b[zEwsfHI}1;ck#Ux`<Cbbx_Lu+w!a&0*!wko*wwo,So,}6Juqxf!E}PigQuyRm`d3(`#8>Rn%:A5B;bZ~%KvhCa!a2!x>k7#Uxb@b{#xaRk7Jw0!)>wwhlShl}6>wwhmShm}6CJvB!.x'hhvj{!!5Bwkhhbaz}x'hivjz~!5Bwkhibaz|xEhTrNu,v-vpD!a%&/)a3a.,%Ro2t[CE{)@3re9b]{%wjo09:rgc:Z&Ro6=<riifuaw&RmoKrNA!%(Ro4>Ro89;Ri`dSaL'UYzxZb)7Rka3xRhT&!,!#^1U}vbaz{>>@=be}yC@:D5bazzKu+A&!}{?ba}y>>@=be}wxBh[t`u~vJvr!%a!a()a,a0a4RoC=]o;Ju(!%RoGRhdwjh`=]oAg>w#Ro?g5vuRo=NvdRl|Ku]C.!&;RoEJvB!%RoORoMBx'h[v+_?w~h`}~5?w~hd~!xKh]oiptu-utv.vp!#%&a30a@a'a+(a/aOp(o~p!RoDJu(!%RoHRhewjha=]oBNvdRl}g>w#Ro@g5vuRo>c[#X']o<CauRoRAd-#Y':RkpauRoQKu]C.!&;RoFJvB!%RoNRoPBx'h]v+_?w~ha}t5?w~he}ue!/UbhYacXaW^Tc&a;b:a-c/#b&aja1(!cL+!bKbt!bmcRc9aIc?8[yW3Dtt94Rg`Jv}!&SiRMzBhEebShEMNuPRe>x7gL#TzuwjirRipc<Z&>on;>z=h-MSh.Mwqczx'a7vj&!>Re4@=ResJt__NuPRi*NuPRi)j]uNr|~FRfzKrJ>_+@Wfy@Wf]2WocKrJ<!+'@Wg%g/QRl@@Jv`!&awRl<wsfFIzgLu(w*!.*&ShBMwvhIRhI9;RhNx1hK'!#Sn]Mx1hK~0!#:2<H~7cNu+w7D*'1ZtW>Rn1~?rOc:Z&Rn2=<rQ<7wjh&=BSnLMc]#X(6Vz)w[b=a!U#9wzgMc3#&(RgMRitRis<x,gKt`ax!&+SioM=BSilMc3#&(RgKRinRimKurB,!&SiQMzBhDebShDM6BJQ!(P~Efx978B2@@=I}WLrJw!!,a*&@G}O@9wkibRid@@x'fKwC!&SlDMSfLMjUv~Q~EfKKv3@a+!(hFv-]mpx/hYZ(C5RiWz<o/MwkhY?So/M@x,gbvfB*&!SgEM:SoeeehFu3:Rgbda(,^TZa)X/7Sg[eb:2RgI~BrMC@wgkc:wwkcRerx3h(uUvK!&*,SnOM4Sh*MArRg;wHRh(x=h;rJvPwI!a4',a'0@Wg&=BSh/Mg>w=Rh=g3w*wwgGRgGcW(X#;Sg}M2Gzk@Jv`!&awRl=wsfGIz`dKZ*T'Y-:RhR7RhQg5u-p`j6v(us5d,#Y+~Awkia?RicOuNBwkibba}Ld6p~tyu_vbAa'a+!a/'a3aEa8a!>Sh,ebJv{!&Sh@ebSaReb9;SgwebNuPRi(NvdRl)NuPRi'hHu^<Rm^Jvv_@Wl(g;u1Si/ebKu'B&!*Sh?eb@Wl'z@aPeb95Si.ebcpputyvjB)!,&a+0a%ShAMWeK@G}C@WfJ9;RhMwvhH9w{ia}ix,hJvRA1(!zAn[MRhHx1hJ~*!#hFv(BSn[MBJQ!(@@=I~'978B2@@=I}2db.Ua<'X}+T#a0XaG2G}E;wkg|wuh!Rh!x,hZu,@)!&So0MVy)C5RiXACJvB!&5RiY5RiZg8w)cG}*T#2@bU}=KsA>(!a.3wkhZba~(x,h^u(A!&(SoCMRhb5Bz=h[eb?w~hb~6x,h_u(A!&(SoDMRhc5Bz=h]eb?w~hc~6e)aA1T#T,^^^c-bMb&blcPaP(a/!0!bA=b5c@a(!bfbrc#2afwmhARnjwchORnp2Wlf3DtsNvdRl-2@wpa<]m0bx(#:awRk2@Jw3!%RfhwpfgRlnKQB%!(G{V@G|'NuuRl6d='T+Y#VyUg<v~Rl~==G|<Jv+'!aYShC}6@B<5?ba~8@Jw3'!g2QRljhLrpWlOd+#Y'g.w'rIg>w*wgj@g-u0Rj@Lu+wT&)ZtUauq]~GrGci&U#F|39:rELrNvj!.%*RhCwunfw~nf~:9;Ri]>wtnhg;wHRnhx3hDs@v~!/+'@Wfr@9RkSNu&Rlo=@<5GzoKs0@_+@Wl+@awRkmJuh!-3d(}pY#qWJvj!%Rm(:Jw3!%Rm,Rm*de&!1U-U#`)Re;@G|.@9Ri82@wjfvRlq=@<5GzpLvOvr!).&2RlF8Rf`C=x!eE{.Jw3_g2QRlkhLrpWlPde(!#U{s,UXa*Ta'[y'g:v>ReS;x0PZ&RnlRnn~HrKJw1}f!=x!eB|2w]aP(#Xa&a*Ta.Ua2a7=]iOd'#Y&Ro&WnWg;u.RiDg6vjRiBNvdRlzhNvj]nYJuW_2Wm3x)kFze{9d])!a.!,Y01!#&aC!a3RndC=ox~BrC@2b^{pg,rlse7x'ksuq!%Rm.E{xidw(wBRmGx9o+)X#wwo-So-}69:Rl4@xSf@a#XZ'X)X,Ta(/ARl8b[xc>RfY:RlI:RfQwlg.ARl:9;Rlwdn'#^XafaQa1X1TaHTa)@b[{zcZ#X'7RkwWg@Ou4ARn&x)kG#{,g7u/RkGdH'U#Y*Vz'Wm&CARm|bx#(A]gUbUzJj9Q~=d,#Y(56H}l978H{U7d,0#U*2>ABb_xZ978BbU{e~AJQ{g!978BbU{hxMh?ad{oUYZ.x1h?{l!#:2<H{mx3n[t{vl!,&a%3Ro(z=iS}6ARnr=Bwsn^wvn`Rnbd`*T}B0!#^X'BG{c9b]{a>>@=be}F?JvS!&BG{d7BG}(Bde#`a1X,Ya@!a'P~=wxf@2bZ}I56B2@@=aybb}08@55B9;5bb}<j3vLv;<Jw3&!>Rfg=ayb^}&OuNBKuLA!)a!P~=x#fD{f2@>==<bbzl?C972@@=Ix^d6rSu,v7w*C(0a)a6#B+a%!sQ[y?3Dt%3[xn~<5rLOu!5p@Ku+D#'!t7~GrP~?rNKvlaya7'!h+v-5qMg=t|cd,U#5AAaa5Abb{S@52B5@a[@52B5Gx[iXueu;d<#`a(!/549C;ag>23ExY5@Dah89b^~689Jv)!~2b[~1Lv'w(%*!a#bX|aPrmawRe]keu7uhv-q6rxu,q`xTo]/a5aU!bNaDXbi!b-!ao!b<bwA!#5@B932:aV2G|:d-)Y#hJrL>RhG<7@C5<H|_=Cau:5aj5@B932:bJ|ng>vIbs)#?C2F|9jPv0w.vISh-MKvUaz(.!9ABbb|[5;5<H|Eg>unwfh;9:4E|YjQsBt|vjx'hYq3!(?C2F|J:2<BaY?C2F|GOu!5x,g|p{ah!-(?C2F|c9:4E|OjXuvvNr}:Rh&i[w*t|cd+U#jJvsu)vsSn~Mkfrmu9p}u7vwv]So!McW#Xa!ax5@A5aY:5;5<H|>kJv~vYrquJu3x4ib#T)2@SmZM?C2F|Bj:rmu9@xPhI(a*a#U#`a3-5Abb|L~@:RhK9:4E|0@52B5G|#C::aY?C2F|-:2<BaY?C2F|.5Jvk!a)javYrquJu3x4ia#T)2@SmYM?C2F|HAxPhH(!a#U#`a*-5Abb|4~@:RhJ9:4E|R@52B5G|F:2<BaY?C2F|Sc^#Xa2j=Qq5CJvB!-g<v{z;hhM?C2F|Zi[vrv{z;hiM?C2F|XKsA>!a)-g<v{z;h[eb?C2F|]i[vrv{z;h]eb?C2F|^iZu.vix,hZq3ah!.(?C2F|QOu!5ShXM:2<BaY?C2F|P", 13494, 2713, 49, 25, 61);

  // ../../workspace-sdd/agenthub-desktop/node_modules/entities/dist/internal/bin-trie-flags.js
  var BinTrieFlags;
  (function(BinTrieFlags2) {
    BinTrieFlags2[BinTrieFlags2["VALUE_LENGTH"] = 49152] = "VALUE_LENGTH";
    BinTrieFlags2[BinTrieFlags2["FLAG13"] = 8192] = "FLAG13";
    BinTrieFlags2[BinTrieFlags2["BRANCH_LENGTH"] = 8064] = "BRANCH_LENGTH";
    BinTrieFlags2[BinTrieFlags2["JUMP_TABLE"] = 127] = "JUMP_TABLE";
    BinTrieFlags2[BinTrieFlags2["VALUE_MASK"] = 8191] = "VALUE_MASK";
  })(BinTrieFlags || (BinTrieFlags = {}));

  // ../../workspace-sdd/agenthub-desktop/node_modules/entities/dist/decode.js
  var CharCodes;
  (function(CharCodes2) {
    CharCodes2[CharCodes2["AMP"] = 38] = "AMP";
    CharCodes2[CharCodes2["NUM"] = 35] = "NUM";
    CharCodes2[CharCodes2["SEMI"] = 59] = "SEMI";
    CharCodes2[CharCodes2["EQUALS"] = 61] = "EQUALS";
    CharCodes2[CharCodes2["ZERO"] = 48] = "ZERO";
    CharCodes2[CharCodes2["NINE"] = 57] = "NINE";
    CharCodes2[CharCodes2["LOWER_A"] = 97] = "LOWER_A";
    CharCodes2[CharCodes2["LOWER_X"] = 120] = "LOWER_X";
  })(CharCodes || (CharCodes = {}));
  var TO_LOWER_BIT = 32;
  var CONSUMED_SHIFT = 21;
  var CODE_POINT_MASK = 2097151;
  var CONSUMED_OVERFLOW = 2047;
  var longNumericConsumed = 0;
  function unpackConsumed(packed) {
    const consumed = packed >>> CONSUMED_SHIFT;
    return consumed === CONSUMED_OVERFLOW ? longNumericConsumed : consumed;
  }
  function isNumber(code2) {
    return code2 - CharCodes.ZERO >>> 0 <= 9;
  }
  function isHexadecimalCharacter(code2) {
    return (code2 | TO_LOWER_BIT) - CharCodes.LOWER_A >>> 0 <= 5;
  }
  function isAlpha(code2) {
    return (code2 | TO_LOWER_BIT) - CharCodes.LOWER_A >>> 0 <= 25;
  }
  function isEntityInAttributeInvalidEnd(code2) {
    return code2 === CharCodes.EQUALS || isAlpha(code2) || isNumber(code2);
  }
  var EntityDecoderState;
  (function(EntityDecoderState2) {
    EntityDecoderState2[EntityDecoderState2["EntityStart"] = 0] = "EntityStart";
    EntityDecoderState2[EntityDecoderState2["NumericStart"] = 1] = "NumericStart";
    EntityDecoderState2[EntityDecoderState2["NumericDecimal"] = 2] = "NumericDecimal";
    EntityDecoderState2[EntityDecoderState2["NumericHex"] = 3] = "NumericHex";
    EntityDecoderState2[EntityDecoderState2["NamedEntity"] = 4] = "NamedEntity";
  })(EntityDecoderState || (EntityDecoderState = {}));
  var DecodingMode;
  (function(DecodingMode2) {
    DecodingMode2[DecodingMode2["Legacy"] = 0] = "Legacy";
    DecodingMode2[DecodingMode2["Strict"] = 1] = "Strict";
    DecodingMode2[DecodingMode2["Attribute"] = 2] = "Attribute";
  })(DecodingMode || (DecodingMode = {}));
  function determineBranch(decodeTree, current, nodeIndex, char) {
    const branchCount = (current & BinTrieFlags.BRANCH_LENGTH) >> 7;
    const jumpOffset = current & BinTrieFlags.JUMP_TABLE;
    if (jumpOffset) {
      if (branchCount === 0) {
        return char === jumpOffset ? nodeIndex : -1;
      }
      const slot = char - jumpOffset;
      if (slot >>> 0 >= branchCount)
        return -1;
      const stored = decodeTree[nodeIndex + slot];
      return stored === 0 ? -1 : nodeIndex + branchCount + stored - 1 & 65535;
    }
    if (branchCount === 0)
      return -1;
    const packedKeySlots = branchCount + 1 >> 1;
    const branchEnd = nodeIndex + packedKeySlots + branchCount;
    for (let index = 0; index < branchCount; index++) {
      const packed = decodeTree[nodeIndex + (index >> 1)];
      const key = packed >> ((index & 1) << 3) & 255;
      if (key === char) {
        const pointerIndex = nodeIndex + packedKeySlots + index;
        return branchEnd + decodeTree[pointerIndex] & 65535;
      }
      if (key > char)
        return -1;
    }
    return -1;
  }
  function readTrieValue(decodeTree, nodeIndex, valueLength) {
    if (valueLength === 1) {
      return String.fromCharCode(decodeTree[nodeIndex] & BinTrieFlags.VALUE_MASK);
    }
    if (valueLength === 2) {
      return String.fromCharCode(decodeTree[nodeIndex + 1]);
    }
    return String.fromCharCode(decodeTree[nodeIndex + 1], decodeTree[nodeIndex + 2]);
  }
  function parseNumericEntity(input, numberStart, inputLength) {
    let offset = numberStart + 1;
    let cp = 0;
    let digitStart = offset;
    if (offset < inputLength && (input.charCodeAt(offset) | TO_LOWER_BIT) === CharCodes.LOWER_X) {
      offset += 1;
      digitStart = offset;
      while (offset < inputLength) {
        const char = input.charCodeAt(offset);
        if (isNumber(char)) {
          cp = cp * 16 + (char - CharCodes.ZERO);
        } else if (isHexadecimalCharacter(char)) {
          cp = cp * 16 + ((char | TO_LOWER_BIT) - CharCodes.LOWER_A + 10);
        } else {
          break;
        }
        offset += 1;
      }
    } else {
      while (offset < inputLength) {
        const digit = input.charCodeAt(offset) - CharCodes.ZERO;
        if (digit >>> 0 > 9)
          break;
        cp = cp * 10 + digit;
        offset += 1;
      }
    }
    if (offset === digitStart)
      return 0;
    if (offset < inputLength && input.charCodeAt(offset) === CharCodes.SEMI) {
      offset += 1;
    }
    if (cp > 1114111)
      cp = 1114112;
    let consumed = offset - numberStart;
    if (consumed >= CONSUMED_OVERFLOW) {
      longNumericConsumed = consumed;
      consumed = CONSUMED_OVERFLOW;
    }
    return consumed << CONSUMED_SHIFT | cp;
  }
  function decodeWithTrie(input, isStrict, isAttribute) {
    const decodeTree = htmlDecodeTree;
    let offset = input.indexOf("&");
    if (offset < 0)
      return input;
    const inputLength = input.length;
    let chunkStart = 0;
    let result = "";
    const root = decodeTree[0];
    const rootJumpOffset = root & BinTrieFlags.JUMP_TABLE;
    const rootBranchCount = (root & BinTrieFlags.BRANCH_LENGTH) >> 7;
    do {
      const entityStart = offset + 1;
      const firstChar = input.charCodeAt(entityStart);
      let consumed;
      let value;
      if (firstChar === CharCodes.NUM) {
        const packed = parseNumericEntity(input, entityStart, inputLength);
        consumed = unpackConsumed(packed);
        if (isStrict && consumed > 0 && input.charCodeAt(entityStart + consumed - 1) !== CharCodes.SEMI) {
          consumed = 0;
        }
        value = consumed === 0 ? "" : codePointToString(packed & CODE_POINT_MASK);
      } else if (isAlpha(firstChar)) {
        consumed = 0;
        value = "";
        const rootSlotIndex = firstChar - rootJumpOffset;
        let nodeIndex;
        if (rootSlotIndex >>> 0 < rootBranchCount) {
          const stored = decodeTree[1 + rootSlotIndex];
          nodeIndex = stored === 0 ? -1 : rootBranchCount + stored & 65535;
        } else {
          nodeIndex = -1;
        }
        let bestNodeIndex = 0;
        let bestValueLength = 0;
        let current = nodeIndex < 0 ? 0 : decodeTree[nodeIndex];
        let index = entityStart + 1;
        trie: while (index < inputLength) {
          while (
            // Value-less, non-run node with a nonzero jump offset.
            (current & (BinTrieFlags.VALUE_LENGTH | BinTrieFlags.FLAG13)) === 0 && (current & BinTrieFlags.JUMP_TABLE) !== 0
          ) {
            const jumpOffset = current & BinTrieFlags.JUMP_TABLE;
            const branchCount = (current & BinTrieFlags.BRANCH_LENGTH) >> 7;
            if (branchCount === 0) {
              if (input.charCodeAt(index) !== jumpOffset)
                break trie;
              nodeIndex += 1;
            } else {
              const slot = input.charCodeAt(index) - jumpOffset;
              if (slot >>> 0 >= branchCount)
                break trie;
              const stored = decodeTree[nodeIndex + 1 + slot];
              if (stored === 0)
                break trie;
              nodeIndex = nodeIndex + branchCount + stored & 65535;
            }
            current = decodeTree[nodeIndex];
            index += 1;
            if (index >= inputLength)
              break trie;
          }
          if ((current & (BinTrieFlags.VALUE_LENGTH | BinTrieFlags.FLAG13)) === BinTrieFlags.FLAG13) {
            const runLength = (current & BinTrieFlags.BRANCH_LENGTH) >> 7;
            if (input.charCodeAt(index) !== (current & BinTrieFlags.JUMP_TABLE)) {
              break;
            }
            index += 1;
            const remaining = runLength - 1;
            let wordIndex = nodeIndex + 1;
            let charIndexInPacked = 0;
            for (; charIndexInPacked + 1 < remaining; charIndexInPacked += 2) {
              const packed = decodeTree[wordIndex];
              if (input.charCodeAt(index) !== (packed & 255))
                break trie;
              index += 1;
              if (input.charCodeAt(index) !== (packed >> 8 & 255))
                break trie;
              index += 1;
              wordIndex += 1;
            }
            if (charIndexInPacked < remaining) {
              if (input.charCodeAt(index) !== (decodeTree[wordIndex] & 255))
                break;
              index += 1;
            }
            nodeIndex += 1 + (runLength >> 1);
            current = decodeTree[nodeIndex];
            continue;
          }
          const valueLength = current >>> 14;
          const char = input.charCodeAt(index);
          if (valueLength !== 0) {
            if (char === CharCodes.SEMI) {
              consumed = index - entityStart + 1;
              value = valueLength === 1 ? String.fromCharCode(current & BinTrieFlags.VALUE_MASK) : readTrieValue(decodeTree, nodeIndex, valueLength);
              break;
            }
            if (!isStrict && (current & BinTrieFlags.FLAG13) === 0) {
              consumed = index - entityStart;
              bestNodeIndex = nodeIndex;
              bestValueLength = valueLength;
            }
            if (valueLength === 1)
              break;
          }
          const next = determineBranch(decodeTree, current, nodeIndex + (valueLength || 1), char);
          if (next < 0)
            break;
          nodeIndex = next;
          current = decodeTree[nodeIndex];
          index += 1;
        }
        if (value === "") {
          const finalVL = current >>> 14;
          if (finalVL !== 0 && !isStrict && (current & BinTrieFlags.FLAG13) === 0) {
            consumed = index - entityStart;
            bestNodeIndex = nodeIndex;
            bestValueLength = finalVL;
          }
          if (consumed > 0) {
            value = readTrieValue(decodeTree, bestNodeIndex, bestValueLength);
          }
        }
      } else {
        consumed = 0;
        value = "";
      }
      if (consumed === 0 || isAttribute && firstChar !== CharCodes.NUM && input.charCodeAt(entityStart + consumed - 1) !== CharCodes.SEMI && entityStart + consumed < inputLength && isEntityInAttributeInvalidEnd(input.charCodeAt(entityStart + consumed))) {
        offset = entityStart;
      } else {
        if (chunkStart < offset) {
          result += input.slice(chunkStart, offset);
        }
        result += value;
        offset = chunkStart = entityStart + consumed;
      }
      if (input.charCodeAt(offset) !== CharCodes.AMP) {
        offset = input.indexOf("&", offset);
      }
    } while (offset >= 0);
    return result + input.slice(chunkStart);
  }
  function decodeHTMLStrict(htmlString) {
    return decodeWithTrie(htmlString, true, false);
  }

  // ../../workspace-sdd/agenthub-desktop/node_modules/entities/dist/index.js
  var EntityLevel;
  (function(EntityLevel2) {
    EntityLevel2[EntityLevel2["XML"] = 0] = "XML";
    EntityLevel2[EntityLevel2["HTML"] = 1] = "HTML";
  })(EntityLevel || (EntityLevel = {}));
  var EncodingMode;
  (function(EncodingMode2) {
    EncodingMode2[EncodingMode2["UTF8"] = 0] = "UTF8";
    EncodingMode2[EncodingMode2["ASCII"] = 1] = "ASCII";
    EncodingMode2[EncodingMode2["Extensive"] = 2] = "Extensive";
    EncodingMode2[EncodingMode2["Attribute"] = 3] = "Attribute";
    EncodingMode2[EncodingMode2["Text"] = 4] = "Text";
  })(EncodingMode || (EncodingMode = {}));

  // ../../workspace-sdd/agenthub-desktop/node_modules/linkify-it/build/index.mjs
  var REBuilder = class {
    src_Any = Any.source;
    src_Cc = Cc.source;
    src_Z = Z.source;
    src_P = P.source;
    src_ZPCc = [
      this.src_Z,
      this.src_P,
      this.src_Cc
    ].join("|");
    src_ZCc = [this.src_Z, this.src_Cc].join("|");
    cache = {};
    opts = {
      maxLength: 1e4,
      urlAuth: false,
      schema_names: []
    };
    constructor(opts = {}) {
      this.opts = {
        ...this.opts,
        ...opts
      };
    }
    set(opts = {}) {
      this.opts = {
        ...this.opts,
        ...opts
      };
      this.cache = {};
      return this;
    }
    escapeRE(str) {
      return str.replace(/[.?*+^$[\]\\(){}|-]/g, "\\$&");
    }
    nestedPairRE(open, close, depth = 4) {
      const openRE = this.escapeRE(open);
      const closeRE = this.escapeRE(close);
      const atom = `(?:(?!${this.src_ZCc}|${openRE}|${closeRE}).)`;
      let pair = `${openRE}${atom}{0,1000}${closeRE}`;
      for (let level = 2; level <= depth; level++) pair = `${openRE}(?:${atom}|${pair}){0,1000}${closeRE}`;
      return pair;
    }
    get_text_separators() {
      return this.cache.text_separators ??= /[><\uff5c]/;
    }
    get_pseudo_letter() {
      return this.cache.src_pseudo_letter ??= new RegExp(`(?:(?!${this.get_text_separators().source}|${this.src_ZPCc})(?:${this.src_Any}))`);
    }
    get_ipv4_addr() {
      return this.cache.src_ip4 ??= /* @__PURE__ */ new RegExp("(?:(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9][0-9]|[0-9])[.]){3}(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9][0-9]|[0-9])");
    }
    get_ipv6_addr() {
      const h16 = "[0-9A-Fa-f]{1,4}";
      const ls32 = `(?:(?:${h16}:${h16})|${this.get_ipv4_addr().source})`;
      return this.cache.src_ip6_addr ??= new RegExp(`(?:(?:${h16}:){6}${ls32}|::(?:${h16}:){5}${ls32}|(?:${h16})?::(?:${h16}:){4}${ls32}|(?:(?:${h16}:){0,1}${h16})?::(?:${h16}:){3}${ls32}|(?:(?:${h16}:){0,2}${h16})?::(?:${h16}:){2}${ls32}|(?:(?:${h16}:){0,3}${h16})?::${h16}:${ls32}|(?:(?:${h16}:){0,4}${h16})?::${ls32}|(?:(?:${h16}:){0,5}${h16})?::${h16}|(?:(?:${h16}:){0,6}${h16})?::)`);
    }
    get_ipv6_url_host() {
      return this.cache.src_ip6_host ??= new RegExp(`\\[${this.get_ipv6_addr().source}\\]`);
    }
    get_ipv6_mail_host() {
      return this.cache.src_ipv6_mail_host ??= new RegExp(`\\[IPv6:${this.get_ipv6_addr().source}\\]`);
    }
    get_auth() {
      return this.cache.src_auth ??= new RegExp(`(?:(?:(?!${this.src_ZCc}|[@/\\[\\]()]).){1,50}@)?`);
    }
    get_port() {
      return this.cache.src_port ??= /* @__PURE__ */ new RegExp("(?::(?:6(?:[0-4]\\d{3}|5(?:[0-4]\\d{2}|5(?:[0-2]\\d|3[0-5])))|[1-5]?\\d{1,4}))?");
    }
    get_host_terminator() {
      return this.cache.src_host_terminator ??= new RegExp(`(?=$|${this.get_text_separators().source}|${this.src_ZPCc})(?!${this.opts["---"] ? "-(?!--)|" : "-|"}_|:\\d|\\.-|\\.(?!$|${this.src_ZPCc}))`);
    }
    get_path_terminator() {
      return this.cache.src_path_terminator ??= new RegExp(`${this.src_ZPCc}|${this.get_text_separators().source}`);
    }
    get_path() {
      return this.cache.src_path ??= new RegExp(`(?:[/?#](?:${this.nestedPairRE("[", "]")}|${this.nestedPairRE("(", ")")}|${this.nestedPairRE("{", "}")}|\\"(?:(?!${this.src_ZCc}|["]).){1,100}\\"|\\'(?:(?!${this.src_ZCc}|[']).){1,100}\\'|\\'(?=${this.get_pseudo_letter().source}|[-]|:[a-zA-Z0-9])|\\.{2,20}[:]?[a-zA-Z0-9%/&]|\\.(?!${this.src_ZCc}|[.)]|$)|` + (this.opts["---"] ? "\\-(?!--(?:[^-]|$))(?:-{0,19})|" : "\\-{1,20}|") + `,(?!${this.src_ZCc}|$)|;(?!${this.src_ZCc}|$)|\\!{1,20}(?!${this.src_ZCc}|[!]|$)|\\?(?!${this.src_ZCc}|[?]|$)|` + this.get_path_extra().source + `[\\\\/:%@#&=_~*]|(?!${this.get_path_terminator().source}).){1,${this.opts.maxLength}}|\\/)?`);
    }
    get_mail_name() {
      return this.cache.src_mail_name ??= /* @__PURE__ */ new RegExp("[-!#$%&'*+/=?^_`{|}~a-zA-Z0-9](?:[-!#$%&'*+/=?^_`{|}~a-zA-Z0-9]|[.](?=[-!#$%&'*+/=?^_`{|}~a-zA-Z0-9])){0,63}");
    }
    get_xn() {
      return this.cache.src_xn ??= /* @__PURE__ */ new RegExp("xn--[a-z0-9\\-]{1,59}");
    }
    get_tld() {
      if (this.cache.tld) return this.cache.tld;
      const tlds_src = [...new Set(this.opts.tlds || [])].sort().reverse().join("|");
      this.cache.tld = new RegExp(`${tlds_src || "$#none#$"}|${this.get_xn().source}`);
      return this.cache.tld;
    }
    get_domain_root() {
      return this.cache.src_domain_root ??= new RegExp("(?:" + this.get_xn().source + `|${this.get_pseudo_letter().source}{1,63})`);
    }
    get_domain() {
      return this.cache.src_domain ??= new RegExp(`(?:(?:${this.get_pseudo_letter().source})|(?:${this.get_pseudo_letter().source}(?:-|${this.get_pseudo_letter().source}){0,61}${this.get_pseudo_letter().source}))`);
    }
    get_url_host_port() {
      return this.cache.url_host_port ??= new RegExp("(?:" + this.get_ipv6_url_host().source + `|(?:(?:(?:${this.get_domain().source})\\.){0,10}${this.get_domain().source}))` + this.get_port().source + this.get_host_terminator().source);
    }
    get_fuzzy_url_host() {
      return this.cache.fuzzy_url_host ??= new RegExp(`(?:(?:${this.get_domain().source})\\.){1,10}(?:${this.get_tld().source})` + this.get_host_terminator().source, "i");
    }
    get_mail_host() {
      return this.cache.src_mail_host ??= new RegExp("(?:" + this.get_ipv6_mail_host().source + `|(?:(?:(?:${this.get_domain().source})\\.){0,4}${this.get_domain().source}))` + this.get_host_terminator().source);
    }
    get_fuzzy_mail_host() {
      return this.cache.src_fuzzy_mail_host ??= new RegExp("(?:" + this.get_ipv6_mail_host().source + `|(?:(?:(?:${this.get_domain().source})[.]){1,4}${this.get_domain_root().source}))` + this.get_host_terminator().source);
    }
    get_path_extra() {
      return this.cache.src_path_extra ??= /* @__PURE__ */ new RegExp("");
    }
    get_fuzzy_mail_host_search() {
      return this.cache.mail_fuzzy_host_search ??= new RegExp(`@${this.get_fuzzy_mail_host().source}`, "ig");
    }
    get_tld_search() {
      return this.cache.tld_search ??= new RegExp(`\\.(?:${this.get_tld().source})` + this.get_host_terminator().source, "ig");
    }
    get_fuzzy_ipv4_search() {
      return this.cache.fuzzy_ipv4_search ??= new RegExp(`(?:^|(?![.:/\\-_@])(?:[$+<=>^\`|\uFF5C]|${this.src_ZPCc}))(${this.get_ipv4_addr().source})` + this.get_host_terminator().source, "ig");
    }
    get_fuzzy_link_host_validator() {
      return this.cache.fuzzy_link_host_validator ??= new RegExp(`(?![.:/\\-_@])(?:[$+<=>^\`|\uFF5C]|${this.src_ZPCc})((?![$+<=>^\`|\uFF5C])${this.get_fuzzy_url_host().source})$`, "i");
    }
    get_fuzzy_link_host_at_start_validator() {
      return this.cache.fuzzy_link_host_at_start_validator ??= new RegExp(`(?:^|(?![.:/\\-_@])(?:[$+<=>^\`|\uFF5C]|${this.src_ZPCc}))((?![$+<=>^\`|\uFF5C])${this.get_fuzzy_url_host().source})$`, "i");
    }
    get_path_validator() {
      return this.cache.path_validator ??= new RegExp(this.get_path().source, "iy");
    }
    get_http_validator() {
      return this.cache.http_validator ??= new RegExp("\\/\\/" + (this.opts.urlAuth ? this.get_auth().source : "") + this.get_url_host_port().source + this.get_path().source, "iy");
    }
    get_relative_proto_validator() {
      return this.cache.relative_proto_validator ??= new RegExp((this.opts.urlAuth ? this.get_auth().source : "") + `(?:localhost|${this.get_ipv6_url_host().source}|(?:(?:${this.get_domain().source})[.]){1,10}${this.get_domain_root().source})` + this.get_port().source + this.get_host_terminator().source + this.get_path().source, "iy");
    }
    get_mail_name_validator() {
      return this.cache.mail_name_validator ??= new RegExp(`(?:^|${this.get_text_separators().source}|"|\\(|${this.src_ZCc})(${this.get_mail_name().source})$`);
    }
    get_mailto_validator() {
      return this.cache.mailto_validator ??= new RegExp(`${this.get_mail_name().source}@${this.get_mail_host().source}`, "iy");
    }
    get_schema_names() {
      return this.cache.schema_names ??= new RegExp((this.opts.schema_names || []).map((name) => this.escapeRE(name)).join("|"));
    }
    get_schema_search() {
      return this.cache.schema_search ??= new RegExp(`(^|(?!_)(?:[><\uFF5C]|${this.src_ZPCc}))(${this.get_schema_names().source})`, "ig");
    }
    get_schema_at_start() {
      return this.cache.schema_at_start ??= new RegExp(`^${this.get_schema_search().source}`, "i");
    }
  };
  var web_schema = {
    validate: (text2, pos, self) => {
      const re = self.re.get_http_validator();
      re.lastIndex = pos;
      const m = re.exec(text2);
      return m ? m[0].length : 0;
    },
    normalize: (match, self) => self.normalize(match)
  };
  var defaultSchemas = {
    "http:": web_schema,
    "https:": web_schema,
    "ftp:": web_schema,
    "//": {
      validate: function(text2, pos, self) {
        if (pos >= 3 && (text2[pos - 3] === ":" || text2[pos - 3] === "/")) return 0;
        const re = self.re.get_relative_proto_validator();
        re.lastIndex = pos;
        const m = re.exec(text2);
        return m ? m[0].length : 0;
      },
      normalize: (match, self) => self.normalize(match)
    },
    "mailto:": {
      validate: function(text2, pos, self) {
        const re = self.re.get_mailto_validator();
        re.lastIndex = pos;
        const m = re.exec(text2);
        return m ? m[0].length : 0;
      },
      normalize: (match, self) => self.normalize(match)
    }
  };
  var tlds_2ch = "a:cdefgilmnoqrstuwxz|b:abdefghijmnorstvwyz|c:acdfghiklmnoruvwxyz|d:ejkmoz|e:cegrstu|f:ijkmor|g:abdefghilmnpqrstuwy|h:kmnrtu|i:delmnoqrst|j:emop|k:eghimnprwyz|l:abcikrstuvy|m:acdeghklmnopqrstuvwxyz|n:acefgilopruz|o:m|p:aefghklmnrstwy|q:a|r:eosuw|s:abcdeghijklmnortuvxyz|t:cdfghjklmnortvwz|u:agksyz|v:aceginu|w:fs|y:et|z:amw";
  var tlds_default = "biz|com|edu|gov|net|org|pro|web|xxx|aero|asia|coop|info|museum|name|shop|\u0440\u0444";
  function unpackTlds() {
    const result = tlds_default.split("|");
    tlds_2ch.split("|").forEach((item) => {
      const sep = item.indexOf(":");
      const prefix = item.slice(0, sep);
      for (const suffix of item.slice(sep + 1)) result.push(prefix + suffix);
    });
    return result;
  }
  var defaultOptions = {
    fuzzyLink: false,
    fuzzyEmail: true,
    fuzzyIP: false,
    "---": false,
    tlds: unpackTlds(),
    urlAuth: false,
    maxLength: 1e4
  };
  var Match = class {
    /** Prefix (protocol) for matched string. Empty for fuzzy links. */
    schema;
    /** First position of matched string. */
    index;
    /** Next position after matched string. */
    lastIndex;
    /** Matched string. */
    raw;
    /** Normalized text of matched string. */
    text;
    /** Normalized URL of matched string. */
    url;
    constructor(text2, schema, index, lastIndex) {
      const raw = text2.slice(index, lastIndex);
      this.schema = schema.toLowerCase();
      this.index = index;
      this.lastIndex = lastIndex;
      this.raw = raw;
      this.text = raw;
      this.url = raw;
    }
  };
  var LinkifyIt = class {
    __opts__;
    __schemas__;
    re;
    /**
    * Creates new linkifier instance.
    *
    * By default understands:
    *
    * - `http(s)://...` , `ftp://...`, `mailto:...` & `//...` links
    * - "fuzzy" emails (foo@bar.com).
    *
    * See {@link LinkifyConstructorOptions} for available options.
    *
    * @param options Recognition options.
    *
    * @example
    * ```javascript
    * import { LinkifyIt } from 'linkify-it'
    *
    * const linkify = new LinkifyIt({ fuzzyLink: true })
    *
    * linkify
    *   .tlds(require('tlds'))       // Reload with full TLD list
    *   .tlds('onion', true)         // Add unofficial `.onion` domain
    *   .add('ftp:', null)           // Disable `ftp:` protocol
    *   .set({ fuzzyIP: true })      // Enable IPs in fuzzy links
    *
    * console.log(linkify.test('Site github.com!')) // true
    * console.log(linkify.match('Site github.com!'))
    * ```
    */
    constructor(options = {}) {
      const { rebuilder, ...linkifyOptions } = options;
      this.__opts__ = {
        ...defaultOptions,
        ...linkifyOptions
      };
      this.__schemas__ = { ...defaultSchemas };
      this.re = rebuilder || new REBuilder();
      this.re.set({
        ...this.__opts__,
        schema_names: Object.keys(this.__schemas__)
      });
    }
    /**
    * Add new rule definition.
    *
    * `schema` is a link prefix (usually, protocol name with `:` at the end,
    * `skype:` for example). `linkify-it` makes sure that prefix is not
    * preceded with alphanumeric char and symbols. Only whitespaces and
    * punctuation allowed.
    *
    * `definition` is a rule to check tail after link prefix. To disable an
    * existing rule, pass `null`.
    *
    * @param schema Rule name (fixed pattern prefix).
    * @param definition Schema definition, or `null` to disable the rule.
    *
    * See [twitter mentions example](https://github.com/markdown-it/linkify-it/blob/master/examples/twitter.mjs).
    */
    add(schema, definition = null) {
      if (!definition) delete this.__schemas__[schema];
      else {
        const def = {
          normalize: (match, self) => self.normalize(match),
          ...definition
        };
        this.__schemas__[schema] = def;
      }
      this.re.set({
        ...this.__opts__,
        schema_names: Object.keys(this.__schemas__)
      });
      return this;
    }
    /**
    * Set recognition options for links without schema.
    *
    * @param options Recognition options.
    */
    set(options = {}) {
      this.__opts__ = {
        ...this.__opts__,
        ...options
      };
      this.re.set({
        ...this.__opts__,
        schema_names: Object.keys(this.__schemas__)
      });
      return this;
    }
    /**
    * Searches linkifiable pattern and returns `true` on success or `false` on fail.
    *
    * @param text Text to scan.
    */
    test(text2) {
      if (!text2.length) return false;
      let m, re;
      re = this.re.get_schema_search();
      re.lastIndex = 0;
      while ((m = re.exec(text2)) !== null) if (this.testSchemaAt(text2, m[2], re.lastIndex)) return true;
      if (this.__opts__.fuzzyLink && this.__schemas__["http:"]) {
        if (this.__opts__.fuzzyIP) {
          re = this.re.get_fuzzy_ipv4_search();
          re.lastIndex = 0;
          if (re.test(text2)) return true;
        }
        if (this.findFuzzyLinkHost(text2, 0)) return true;
      }
      if (this.__opts__.fuzzyEmail && this.__schemas__["mailto:"]) {
        if (text2.indexOf("@") >= 0) {
          const mailHostRe = this.re.get_fuzzy_mail_host_search();
          const mailNameRe = this.re.get_mail_name_validator();
          mailHostRe.lastIndex = 0;
          while ((m = mailHostRe.exec(text2)) !== null) {
            const name = text2.slice(Math.max(0, m.index - 65), m.index);
            if (mailNameRe.test(name)) return true;
          }
        }
      }
      return false;
    }
    findFuzzyLinkHost(text2, pos) {
      const re = this.re.get_tld_search();
      re.lastIndex = pos;
      let m;
      while ((m = re.exec(text2)) !== null) {
        let start = Math.max(0, pos - 2, m.index - 64);
        if (start > 0 && text2.charCodeAt(start) >= 56320 && text2.charCodeAt(start) <= 57343 && text2.charCodeAt(start - 1) >= 55296 && text2.charCodeAt(start - 1) <= 56319) start--;
        const host = (start === 0 ? this.re.get_fuzzy_link_host_at_start_validator() : this.re.get_fuzzy_link_host_validator()).exec(text2.slice(start, re.lastIndex));
        if (!host) continue;
        const index = re.lastIndex - host[1].length;
        if (index < pos) continue;
        if (this.__opts__["---"] && text2[re.lastIndex] === "-") {
          const fullHost = this.re.get_fuzzy_url_host().exec(text2.slice(index));
          if (fullHost && fullHost[0].length > host[1].length) continue;
        }
        return {
          schema: "",
          index,
          lastIndex: re.lastIndex
        };
      }
    }
    /**
    * Similar to {@link LinkifyIt.test} but checks only specific protocol tail exactly
    * at given position. Returns length of found pattern (0 on fail).
    *
    * @param text Text to scan.
    * @param schema Rule (schema) name.
    * @param pos Text offset to check from.
    */
    testSchemaAt(text2, schema, pos) {
      if (!this.__schemas__[schema.toLowerCase()]) return 0;
      return this.__schemas__[schema.toLowerCase()].validate(text2.slice(0, pos + this.__opts__.maxLength), pos, this);
    }
    /**
    * Returns array of found link descriptions or `null` on fail. We strongly
    * recommend to use {@link LinkifyIt.test} first, for best speed.
    *
    * @param text Text to scan.
    */
    match(text2) {
      const result = [];
      const schemaRe = this.re.get_schema_search();
      let fuzzyIPRe;
      let mailHostRe;
      let mailNameRe;
      let fuzzyDomainCandidate;
      let fuzzyIPCandidate;
      let fuzzyLinkCandidate;
      let fuzzyEmailCandidate;
      let schemaPrefix;
      let schemaDone = false;
      let fuzzyDomainDone = !this.__opts__.fuzzyLink || !this.__schemas__["http:"];
      let fuzzyIPDone = fuzzyDomainDone || !this.__opts__.fuzzyIP;
      let fuzzyEmailDone = false;
      let pos = 0;
      if (!text2.length) return null;
      schemaRe.lastIndex = 0;
      if (!fuzzyIPDone) {
        fuzzyIPRe = this.re.get_fuzzy_ipv4_search();
        fuzzyIPRe.lastIndex = 0;
      }
      if (this.__opts__.fuzzyEmail && this.__schemas__["mailto:"]) {
        mailHostRe = this.re.get_fuzzy_mail_host_search();
        mailHostRe.lastIndex = 0;
        mailNameRe = this.re.get_mail_name_validator();
      }
      for (; ; ) {
        const scanFrom = Math.max(pos - 1, 0);
        if (mailHostRe && mailNameRe && !fuzzyEmailDone && (!fuzzyEmailCandidate || fuzzyEmailCandidate.index < pos)) {
          if (mailHostRe.lastIndex < scanFrom) mailHostRe.lastIndex = scanFrom;
          for (; ; ) {
            const m = mailHostRe.exec(text2);
            if (!m) {
              fuzzyEmailDone = true;
              fuzzyEmailCandidate = void 0;
              break;
            }
            const name = mailNameRe.exec(text2.slice(Math.max(0, m.index - 65), m.index));
            if (!name) continue;
            fuzzyEmailCandidate = {
              schema: "mailto:",
              index: m.index - name[1].length,
              lastIndex: m.index + m[0].length
            };
            if (fuzzyEmailCandidate.index >= pos) break;
            if (mailHostRe.lastIndex < scanFrom) mailHostRe.lastIndex = scanFrom;
          }
        }
        if ((!fuzzyDomainDone || !fuzzyIPDone) && (!fuzzyLinkCandidate || fuzzyLinkCandidate.index < pos)) {
          if (!fuzzyDomainDone && (!fuzzyDomainCandidate || fuzzyDomainCandidate.index < pos)) {
            fuzzyDomainCandidate = this.findFuzzyLinkHost(text2, pos);
            if (!fuzzyDomainCandidate) fuzzyDomainDone = true;
          }
          if (fuzzyIPRe && !fuzzyIPDone && (!fuzzyIPCandidate || fuzzyIPCandidate.index < pos)) {
            if (fuzzyIPRe.lastIndex < pos - 2) fuzzyIPRe.lastIndex = pos - 2;
            for (; ; ) {
              const m = fuzzyIPRe.exec(text2);
              if (!m) {
                fuzzyIPDone = true;
                fuzzyIPCandidate = void 0;
                break;
              }
              fuzzyIPCandidate = {
                schema: "",
                index: fuzzyIPRe.lastIndex - m[1].length,
                lastIndex: fuzzyIPRe.lastIndex
              };
              if (fuzzyIPCandidate.index >= pos) break;
            }
          }
          fuzzyLinkCandidate = fuzzyDomainCandidate;
          if (fuzzyIPCandidate && (!fuzzyLinkCandidate || fuzzyIPCandidate.index <= fuzzyLinkCandidate.index)) fuzzyLinkCandidate = fuzzyIPCandidate;
        }
        let fuzzyCandidate = fuzzyEmailCandidate;
        if (!fuzzyCandidate || fuzzyLinkCandidate && fuzzyLinkCandidate.index < fuzzyCandidate.index) fuzzyCandidate = fuzzyLinkCandidate;
        let schemaCandidate;
        if (!schemaDone) for (; ; ) {
          if (!schemaPrefix) {
            if (schemaRe.lastIndex < scanFrom) schemaRe.lastIndex = scanFrom;
            const m = schemaRe.exec(text2);
            if (!m) {
              schemaDone = true;
              break;
            }
            schemaPrefix = {
              schema: m[2],
              index: m.index + m[1].length,
              lastIndex: m.index + m[0].length
            };
          }
          if (schemaPrefix.index < pos) {
            schemaPrefix = void 0;
            continue;
          }
          if (fuzzyCandidate && schemaPrefix.index > fuzzyCandidate.index) break;
          const prefix = schemaPrefix;
          schemaPrefix = void 0;
          const len = this.testSchemaAt(text2, prefix.schema, prefix.lastIndex);
          if (len) {
            schemaCandidate = {
              schema: prefix.schema,
              index: prefix.index,
              lastIndex: prefix.lastIndex + len
            };
            break;
          }
        }
        let candidate = schemaCandidate;
        if (!candidate || fuzzyEmailCandidate && (fuzzyEmailCandidate.index < candidate.index || fuzzyEmailCandidate.index === candidate.index && fuzzyEmailCandidate.lastIndex > candidate.lastIndex)) candidate = fuzzyEmailCandidate;
        if (fuzzyLinkCandidate && (!candidate || fuzzyLinkCandidate.index <= candidate.index)) {
          const pathRe = this.re.get_path_validator();
          pathRe.lastIndex = fuzzyLinkCandidate.lastIndex;
          const path = pathRe.exec(text2);
          fuzzyLinkCandidate = {
            schema: "",
            index: fuzzyLinkCandidate.index,
            lastIndex: path ? pathRe.lastIndex : fuzzyLinkCandidate.lastIndex
          };
        }
        if (!candidate || fuzzyLinkCandidate && (fuzzyLinkCandidate.index < candidate.index || fuzzyLinkCandidate.index === candidate.index && fuzzyLinkCandidate.lastIndex > candidate.lastIndex)) candidate = fuzzyLinkCandidate;
        if (!candidate) break;
        if (candidate === fuzzyEmailCandidate) fuzzyEmailCandidate = void 0;
        else if (candidate === fuzzyLinkCandidate) fuzzyLinkCandidate = void 0;
        const match = new Match(text2, candidate.schema, candidate.index, candidate.lastIndex);
        if (match.schema) this.__schemas__[match.schema].normalize(match, this);
        else this.normalize(match);
        result.push(match);
        pos = candidate.lastIndex;
      }
      if (result.length) return result;
      return null;
    }
    /**
    * Returns fully-formed (not fuzzy) link if it starts at the beginning
    * of the string, and null otherwise.
    *
    * @param text Text to scan.
    */
    matchAtStart(text2) {
      if (!text2.length) return null;
      const m = this.re.get_schema_at_start().exec(text2);
      if (!m) return null;
      const len = this.testSchemaAt(text2, m[2], m[0].length);
      if (!len) return null;
      const match = new Match(text2, m[2], m.index + m[1].length, m.index + m[0].length + len);
      this.__schemas__[match.schema].normalize(match, this);
      return match;
    }
    /**
    * Load (or merge) new TLDs list. Those are used for fuzzy links (without
    * prefix) to avoid false positives. By default this algorithm is used:
    *
    * - hostname with any 2-letter root zones are ok.
    * - biz|com|edu|gov|net|org|pro|web|xxx|aero|asia|coop|info|museum|name|shop|рф
    *   are ok.
    * - encoded (`xn--...`) root zones are ok.
    *
    * If list is replaced, then exact match for 2-chars root zones will be checked.
    *
    * @param list List of TLDs.
    * @param keepOld Merge with current list if `true` (`false` by default).
    */
    tlds(list2, keepOld = false) {
      list2 = Array.isArray(list2) ? list2 : [list2];
      if (!keepOld) this.__opts__.tlds = list2;
      else this.__opts__.tlds = this.__opts__.tlds.concat(list2);
      this.re.set({
        ...this.__opts__,
        schema_names: Object.keys(this.__schemas__)
      });
      return this;
    }
    /**
    * Default normalizer (if schema does not define its own).
    *
    * @param match Match to normalize.
    */
    normalize(match) {
      if (!match.schema) match.url = `http://${match.url}`;
      if (match.schema === "mailto:" && !/^mailto:/i.test(match.url)) match.url = `mailto:${match.url}`;
    }
  };

  // ../../workspace-sdd/agenthub-desktop/node_modules/punycode.js/punycode.es6.js
  var maxInt = 2147483647;
  var base = 36;
  var tMin = 1;
  var tMax = 26;
  var skew = 38;
  var damp = 700;
  var initialBias = 72;
  var initialN = 128;
  var delimiter = "-";
  var regexPunycode = /^xn--/;
  var regexNonASCII = /[^\0-\x7F]/;
  var regexSeparators = /[\x2E\u3002\uFF0E\uFF61]/g;
  var errors = {
    "overflow": "Overflow: input needs wider integers to process",
    "not-basic": "Illegal input >= 0x80 (not a basic code point)",
    "invalid-input": "Invalid input"
  };
  var baseMinusTMin = base - tMin;
  var floor = Math.floor;
  var stringFromCharCode = String.fromCharCode;
  function error(type) {
    throw new RangeError(errors[type]);
  }
  function map(array, callback) {
    const result = [];
    let length = array.length;
    while (length--) {
      result[length] = callback(array[length]);
    }
    return result;
  }
  function mapDomain(domain, callback) {
    const parts = domain.split("@");
    let result = "";
    if (parts.length > 1) {
      result = parts[0] + "@";
      domain = parts[1];
    }
    domain = domain.replace(regexSeparators, ".");
    const labels = domain.split(".");
    const encoded = map(labels, callback).join(".");
    return result + encoded;
  }
  function ucs2decode(string) {
    const output = [];
    let counter = 0;
    const length = string.length;
    while (counter < length) {
      const value = string.charCodeAt(counter++);
      if (value >= 55296 && value <= 56319 && counter < length) {
        const extra = string.charCodeAt(counter++);
        if ((extra & 64512) == 56320) {
          output.push(((value & 1023) << 10) + (extra & 1023) + 65536);
        } else {
          output.push(value);
          counter--;
        }
      } else {
        output.push(value);
      }
    }
    return output;
  }
  var ucs2encode = (codePoints) => String.fromCodePoint(...codePoints);
  var basicToDigit = function(codePoint) {
    if (codePoint >= 48 && codePoint < 58) {
      return 26 + (codePoint - 48);
    }
    if (codePoint >= 65 && codePoint < 91) {
      return codePoint - 65;
    }
    if (codePoint >= 97 && codePoint < 123) {
      return codePoint - 97;
    }
    return base;
  };
  var digitToBasic = function(digit, flag) {
    return digit + 22 + 75 * (digit < 26) - ((flag != 0) << 5);
  };
  var adapt = function(delta, numPoints, firstTime) {
    let k = 0;
    delta = firstTime ? floor(delta / damp) : delta >> 1;
    delta += floor(delta / numPoints);
    for (; delta > baseMinusTMin * tMax >> 1; k += base) {
      delta = floor(delta / baseMinusTMin);
    }
    return floor(k + (baseMinusTMin + 1) * delta / (delta + skew));
  };
  var decode2 = function(input) {
    const output = [];
    const inputLength = input.length;
    let i = 0;
    let n = initialN;
    let bias = initialBias;
    let basic = input.lastIndexOf(delimiter);
    if (basic < 0) {
      basic = 0;
    }
    for (let j = 0; j < basic; ++j) {
      if (input.charCodeAt(j) >= 128) {
        error("not-basic");
      }
      output.push(input.charCodeAt(j));
    }
    for (let index = basic > 0 ? basic + 1 : 0; index < inputLength; ) {
      const oldi = i;
      for (let w = 1, k = base; ; k += base) {
        if (index >= inputLength) {
          error("invalid-input");
        }
        const digit = basicToDigit(input.charCodeAt(index++));
        if (digit >= base) {
          error("invalid-input");
        }
        if (digit > floor((maxInt - i) / w)) {
          error("overflow");
        }
        i += digit * w;
        const t = k <= bias ? tMin : k >= bias + tMax ? tMax : k - bias;
        if (digit < t) {
          break;
        }
        const baseMinusT = base - t;
        if (w > floor(maxInt / baseMinusT)) {
          error("overflow");
        }
        w *= baseMinusT;
      }
      const out = output.length + 1;
      bias = adapt(i - oldi, out, oldi == 0);
      if (floor(i / out) > maxInt - n) {
        error("overflow");
      }
      n += floor(i / out);
      i %= out;
      output.splice(i++, 0, n);
    }
    return String.fromCodePoint(...output);
  };
  var encode2 = function(input) {
    const output = [];
    input = ucs2decode(input);
    const inputLength = input.length;
    let n = initialN;
    let delta = 0;
    let bias = initialBias;
    for (const currentValue of input) {
      if (currentValue < 128) {
        output.push(stringFromCharCode(currentValue));
      }
    }
    const basicLength = output.length;
    let handledCPCount = basicLength;
    if (basicLength) {
      output.push(delimiter);
    }
    while (handledCPCount < inputLength) {
      let m = maxInt;
      for (const currentValue of input) {
        if (currentValue >= n && currentValue < m) {
          m = currentValue;
        }
      }
      const handledCPCountPlusOne = handledCPCount + 1;
      if (m - n > floor((maxInt - delta) / handledCPCountPlusOne)) {
        error("overflow");
      }
      delta += (m - n) * handledCPCountPlusOne;
      n = m;
      for (const currentValue of input) {
        if (currentValue < n && ++delta > maxInt) {
          error("overflow");
        }
        if (currentValue === n) {
          let q = delta;
          for (let k = base; ; k += base) {
            const t = k <= bias ? tMin : k >= bias + tMax ? tMax : k - bias;
            if (q < t) {
              break;
            }
            const qMinusT = q - t;
            const baseMinusT = base - t;
            output.push(
              stringFromCharCode(digitToBasic(t + qMinusT % baseMinusT, 0))
            );
            q = floor(qMinusT / baseMinusT);
          }
          output.push(stringFromCharCode(digitToBasic(q, 0)));
          bias = adapt(delta, handledCPCountPlusOne, handledCPCount === basicLength);
          delta = 0;
          ++handledCPCount;
        }
      }
      ++delta;
      ++n;
    }
    return output.join("");
  };
  var toUnicode = function(input) {
    return mapDomain(input, function(string) {
      return regexPunycode.test(string) ? decode2(string.slice(4).toLowerCase()) : string;
    });
  };
  var toASCII = function(input) {
    return mapDomain(input, function(string) {
      return regexNonASCII.test(string) ? "xn--" + encode2(string) : string;
    });
  };
  var punycode = {
    /**
     * A string representing the current Punycode.js version number.
     * @memberOf punycode
     * @type String
     */
    "version": "2.3.1",
    /**
     * An object of methods to convert from JavaScript's internal character
     * representation (UCS-2) to Unicode code points, and back.
     * @see <https://mathiasbynens.be/notes/javascript-encoding>
     * @memberOf punycode
     * @type Object
     */
    "ucs2": {
      "decode": ucs2decode,
      "encode": ucs2encode
    },
    "decode": decode2,
    "encode": encode2,
    "toASCII": toASCII,
    "toUnicode": toUnicode
  };
  var punycode_es6_default = punycode;

  // ../../workspace-sdd/agenthub-desktop/node_modules/markdown-it/dist/markdown-it.mjs
  var __defProp2 = Object.defineProperty;
  var __exportAll = (all, flags) => {
    let target = Object.setPrototypeOf({}, null);
    for (var name in all) __defProp2(target, name, {
      get: all[name],
      enumerable: true
    });
    if (!(flags & 1)) __defProp2(target, Symbol.toStringTag, { value: "Module" });
    return flags & 2 ? target : Object.preventExtensions(target);
  };
  var utils_exports = /* @__PURE__ */ __exportAll({
    arrayReplaceAt: () => arrayReplaceAt,
    asciiTrim: () => asciiTrim,
    callable: () => callable,
    escapeHtml: () => escapeHtml,
    escapeRE: () => escapeRE,
    fromCodePoint: () => fromCodePoint,
    isMdAsciiPunct: () => isMdAsciiPunct,
    isPunctChar: () => isPunctChar,
    isPunctCharCode: () => isPunctCharCode,
    isSpace: () => isSpace,
    isValidEntityCode: () => isValidEntityCode,
    isWhiteSpace: () => isWhiteSpace,
    lib: () => lib,
    normalizeReference: () => normalizeReference,
    unescapeAll: () => unescapeAll,
    unescapeMd: () => unescapeMd
  });
  function callable(cls) {
    const wrapper = function(...args) {
      return Reflect.construct(cls, args, new.target && new.target !== wrapper ? new.target : cls);
    };
    Object.defineProperty(wrapper, "name", { value: cls.name });
    Object.setPrototypeOf(wrapper, cls);
    wrapper.prototype = cls.prototype;
    return wrapper;
  }
  function arrayReplaceAt(src, pos, newElements) {
    return [].concat(src.slice(0, pos), newElements, src.slice(pos + 1));
  }
  function isValidEntityCode(c) {
    if (c >= 55296 && c <= 57343) return false;
    if (c >= 64976 && c <= 65007) return false;
    if ((c & 65535) === 65535 || (c & 65535) === 65534) return false;
    if (c >= 0 && c <= 8) return false;
    if (c === 11) return false;
    if (c >= 14 && c <= 31) return false;
    if (c >= 127 && c <= 159) return false;
    if (c > 1114111) return false;
    return true;
  }
  function fromCodePoint(c) {
    if (c > 65535) {
      c -= 65536;
      const surrogate1 = 55296 + (c >> 10);
      const surrogate2 = 56320 + (c & 1023);
      return String.fromCharCode(surrogate1, surrogate2);
    }
    return String.fromCharCode(c);
  }
  var UNESCAPE_MD_RE = /\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g;
  var UNESCAPE_ALL_RE = new RegExp(`${UNESCAPE_MD_RE.source}|${/&([a-z#][a-z0-9]{1,31});/gi.source}`, "gi");
  var DIGITAL_ENTITY_TEST_RE = /^#((?:x[a-f0-9]{1,8}|[0-9]{1,8}))$/i;
  function replaceEntityPattern(match, name) {
    if (name.charCodeAt(0) === 35 && DIGITAL_ENTITY_TEST_RE.test(name)) {
      const code2 = name[1].toLowerCase() === "x" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      if (isValidEntityCode(code2)) return fromCodePoint(code2);
      return match;
    }
    const decoded = decodeHTMLStrict(match);
    if (decoded !== match) return decoded;
    return match;
  }
  function unescapeMd(str) {
    if (str.indexOf("\\") < 0) return str;
    return str.replace(UNESCAPE_MD_RE, "$1");
  }
  function unescapeAll(str) {
    if (str.indexOf("\\") < 0 && str.indexOf("&") < 0) return str;
    return str.replace(UNESCAPE_ALL_RE, function(match, escaped, entity2) {
      if (escaped) return escaped;
      return replaceEntityPattern(match, entity2);
    });
  }
  var HTML_ESCAPE_TEST_RE = /[&<>"]/;
  var HTML_ESCAPE_REPLACE_RE = /[&<>"]/g;
  var HTML_REPLACEMENTS = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;"
  };
  function replaceUnsafeChar(ch) {
    return HTML_REPLACEMENTS[ch];
  }
  function escapeHtml(str) {
    if (HTML_ESCAPE_TEST_RE.test(str)) return str.replace(HTML_ESCAPE_REPLACE_RE, replaceUnsafeChar);
    return str;
  }
  var REGEXP_ESCAPE_RE = /[.?*+^$[\]\\(){}|-]/g;
  function escapeRE(str) {
    return str.replace(REGEXP_ESCAPE_RE, "\\$&");
  }
  function isSpace(code2) {
    switch (code2) {
      case 9:
      case 32:
        return true;
    }
    return false;
  }
  function isWhiteSpace(code2) {
    if (code2 >= 8192 && code2 <= 8202) return true;
    switch (code2) {
      case 9:
      case 10:
      case 11:
      case 12:
      case 13:
      case 32:
      case 160:
      case 5760:
      case 8239:
      case 8287:
      case 12288:
        return true;
    }
    return false;
  }
  function isPunctChar(ch) {
    return P.test(ch) || S.test(ch);
  }
  function isPunctCharCode(code2) {
    if (code2 < 128) return isMdAsciiPunct(code2);
    return isPunctChar(fromCodePoint(code2));
  }
  function isMdAsciiPunct(ch) {
    switch (ch) {
      case 33:
      case 34:
      case 35:
      case 36:
      case 37:
      case 38:
      case 39:
      case 40:
      case 41:
      case 42:
      case 43:
      case 44:
      case 45:
      case 46:
      case 47:
      case 58:
      case 59:
      case 60:
      case 61:
      case 62:
      case 63:
      case 64:
      case 91:
      case 92:
      case 93:
      case 94:
      case 95:
      case 96:
      case 123:
      case 124:
      case 125:
      case 126:
        return true;
      default:
        return false;
    }
  }
  function normalizeReference(str) {
    str = asciiTrim(str).replace(/[ \t\n\r]+/g, " ");
    return str.toLowerCase().toUpperCase();
  }
  function isAsciiTrimmable(c) {
    return c === 32 || c === 9 || c === 10 || c === 13;
  }
  function asciiTrim(str) {
    let start = 0;
    for (; start < str.length; start++) if (!isAsciiTrimmable(str.charCodeAt(start))) break;
    let end = str.length - 1;
    for (; end >= start; end--) if (!isAsciiTrimmable(str.charCodeAt(end))) break;
    return str.slice(start, end + 1);
  }
  var lib = {
    mdurl: mdurl_exports,
    ucmicro: build_exports
  };
  function parseLinkLabel(state2, start, disableNested) {
    var _state$linkLabelEnds, _state$imageLabelEnds;
    const cache = disableNested ? (_state$linkLabelEnds = state2.linkLabelEnds) !== null && _state$linkLabelEnds !== void 0 ? _state$linkLabelEnds : state2.linkLabelEnds = {} : (_state$imageLabelEnds = state2.imageLabelEnds) !== null && _state$imageLabelEnds !== void 0 ? _state$imageLabelEnds : state2.imageLabelEnds = {};
    const max = state2.posMax;
    const cached = cache[start];
    if (cached !== void 0) return cached < max ? cached : -1;
    const oldPos = state2.pos;
    let labelEnd = -1;
    let level = 1;
    state2.pos = start + 1;
    while (state2.pos < max) {
      var _cache$prevPos, _state$linkLabelEnds2;
      const marker = state2.src.charCodeAt(state2.pos);
      if (marker === 93) {
        level--;
        if (level === 0) {
          labelEnd = state2.pos;
          break;
        }
      }
      const prevPos = state2.pos;
      state2.md.inline.skipToken(state2);
      if (marker !== 91) continue;
      if (state2.pos !== prevPos + 1) {
        if (disableNested) break;
        continue;
      }
      if (cache[prevPos] === -1) break;
      const end = (_cache$prevPos = cache[prevPos]) !== null && _cache$prevPos !== void 0 ? _cache$prevPos : (_state$linkLabelEnds2 = state2.linkLabelEnds) === null || _state$linkLabelEnds2 === void 0 ? void 0 : _state$linkLabelEnds2[prevPos];
      if (end !== void 0 && end >= 0) state2.pos = end;
      level++;
    }
    state2.pos = oldPos;
    if (labelEnd >= 0 || max === state2.src.length) cache[start] = labelEnd;
    return labelEnd;
  }
  function parseLinkDestination(str, start, max) {
    let code2;
    let pos = start;
    const result = {
      ok: false,
      pos: 0,
      str: ""
    };
    if (str.charCodeAt(pos) === 60) {
      pos++;
      while (pos < max) {
        code2 = str.charCodeAt(pos);
        if (code2 === 10) return result;
        if (code2 === 60) return result;
        if (code2 === 62) {
          result.pos = pos + 1;
          result.str = unescapeAll(str.slice(start + 1, pos));
          result.ok = true;
          return result;
        }
        if (code2 === 92 && pos + 1 < max && isMdAsciiPunct(str.charCodeAt(pos + 1))) {
          pos += 2;
          continue;
        }
        pos++;
      }
      return result;
    }
    let level = 0;
    while (pos < max) {
      code2 = str.charCodeAt(pos);
      if (code2 === 32) break;
      if (code2 < 32 || code2 === 127) break;
      if (code2 === 92 && pos + 1 < max && isMdAsciiPunct(str.charCodeAt(pos + 1))) {
        pos += 2;
        continue;
      }
      if (code2 === 40) {
        level++;
        if (level > 32) return result;
      }
      if (code2 === 41) {
        if (level === 0) break;
        level--;
      }
      pos++;
    }
    if (start === pos) return result;
    if (level !== 0) return result;
    result.str = unescapeAll(str.slice(start, pos));
    result.pos = pos;
    result.ok = true;
    return result;
  }
  function parseLinkTitle(str, start, max, prev_state) {
    let code2;
    let pos = start;
    const state2 = {
      ok: false,
      can_continue: false,
      pos: 0,
      str: "",
      marker: 0
    };
    if (prev_state) {
      state2.str = prev_state.str;
      state2.marker = prev_state.marker;
    } else {
      if (pos >= max) return state2;
      let marker = str.charCodeAt(pos);
      if (marker !== 34 && marker !== 39 && marker !== 40) return state2;
      start++;
      pos++;
      if (marker === 40) marker = 41;
      state2.marker = marker;
    }
    while (pos < max) {
      code2 = str.charCodeAt(pos);
      if (code2 === state2.marker) {
        state2.pos = pos + 1;
        state2.str += unescapeAll(str.slice(start, pos));
        state2.ok = true;
        return state2;
      } else if (code2 === 40 && state2.marker === 41) return state2;
      else if (code2 === 92 && pos + 1 < max) pos++;
      pos++;
    }
    state2.can_continue = true;
    state2.str += unescapeAll(str.slice(start, pos));
    return state2;
  }
  var helpers_exports = /* @__PURE__ */ __exportAll({
    parseLinkDestination: () => parseLinkDestination,
    parseLinkLabel: () => parseLinkLabel,
    parseLinkTitle: () => parseLinkTitle
  });
  var Token = class {
    constructor(type, tag, nesting) {
      this.map = null;
      this.level = 0;
      this.children = null;
      this.content = "";
      this.markup = "";
      this.info = "";
      this.block = false;
      this.hidden = false;
      this.type = type;
      this.tag = tag;
      this.attrs = null;
      this.nesting = nesting;
      this.meta = null;
    }
    /**
    * Search attribute index by name.
    */
    attrIndex(name) {
      if (!this.attrs) return -1;
      const attrs = this.attrs;
      for (let i = 0, len = attrs.length; i < len; i++) if (attrs[i][0] === name) return i;
      return -1;
    }
    /**
    * Add `[ name, value ]` attribute to list. Init attrs if necessary
    */
    attrPush(attrData) {
      if (this.attrs) this.attrs.push(attrData);
      else this.attrs = [attrData];
    }
    /**
    * Set `name` attribute to `value`. Override old value if exists.
    */
    attrSet(name, value) {
      const idx = this.attrIndex(name);
      const attrData = [name, value];
      if (idx < 0) this.attrPush(attrData);
      else this.attrs[idx] = attrData;
    }
    /**
    * Get the value of attribute `name`, or null if it does not exist.
    */
    attrGet(name) {
      const idx = this.attrIndex(name);
      let value = null;
      if (idx >= 0) value = this.attrs[idx][1];
      return value;
    }
    /**
    * Join value to existing attribute via space. Or create new attribute if not
    * exists. Useful to operate with token classes.
    */
    attrJoin(name, value) {
      const idx = this.attrIndex(name);
      if (idx < 0) this.attrPush([name, value]);
      else this.attrs[idx][1] = `${this.attrs[idx][1]} ${value}`;
    }
  };
  function _typeof(o) {
    "@babel/helpers - typeof";
    return _typeof = "function" == typeof Symbol && "symbol" == typeof Symbol.iterator ? function(o2) {
      return typeof o2;
    } : function(o2) {
      return o2 && "function" == typeof Symbol && o2.constructor === Symbol && o2 !== Symbol.prototype ? "symbol" : typeof o2;
    }, _typeof(o);
  }
  function toPrimitive(t, e) {
    if ("object" != _typeof(t) || !t) return t;
    var r;
    if ("undefined" != typeof Symbol && void 0 !== (r = t[Symbol.toPrimitive])) {
      var i = r.call(t, e || "default");
      if ("object" != _typeof(i)) return i;
      throw new TypeError("@@toPrimitive must return a primitive value.");
    }
    return ("string" === e ? String : Number)(t);
  }
  function toPropertyKey(t) {
    var i = toPrimitive(t, "string");
    return "symbol" == _typeof(i) ? i : i + "";
  }
  function _defineProperty(e, r, t) {
    return (r = toPropertyKey(r)) in e ? Object.defineProperty(e, r, {
      value: t,
      enumerable: true,
      configurable: true,
      writable: true
    }) : e[r] = t, e;
  }
  var Ruler = class {
    constructor() {
      _defineProperty(
        this,
        /** @internal */
        "__rules__",
        []
      );
      _defineProperty(
        this,
        /** @internal */
        "__cache__",
        null
      );
    }
    /** @internal */
    __find__(name) {
      for (let i = 0; i < this.__rules__.length; i++) if (this.__rules__[i].name === name) return i;
      return -1;
    }
    /** @internal */
    __compile__() {
      const chains = /* @__PURE__ */ new Set();
      this.__rules__.forEach((rule) => {
        if (!rule.enabled) return;
        rule.alt.forEach((altName) => {
          if (altName) chains.add(altName);
        });
      });
      this.__cache__ = /* @__PURE__ */ Object.create(null);
      this.__cache__[""] = [];
      this.__rules__.forEach((rule) => {
        if (rule.enabled) this.__cache__[""].push(rule.fn);
      });
      chains.forEach((chain) => {
        this.__cache__[chain] = [];
        this.__rules__.forEach((rule) => {
          if (rule.enabled && rule.alt.indexOf(chain) >= 0) this.__cache__[chain].push(rule.fn);
        });
      });
    }
    /**
    * Replace rule by name with new function & options. Throws error if name not
    * found.
    *
    * @example Replace existing typographer replacement rule with new one
    * ```javascript
    * import MarkdownIt from 'markdown-it'
    * const md = new MarkdownIt()
    *
    * md.core.ruler.at('replacements', function replace(state) {
    *   //...
    * });
    * ```
    */
    at(name, fn, options = {}) {
      const index = this.__find__(name);
      if (index === -1) throw new Error(`Parser rule not found: ${name}`);
      this.__rules__[index].fn = fn;
      this.__rules__[index].alt = options.alt || [];
      this.__cache__ = null;
    }
    /**
    * Add new rule to chain before one with given name. See also
    * {@link Ruler.after}, {@link Ruler.push}.
    *
    * @example
    * ```javascript
    * import MarkdownIt from 'markdown-it'
    * const md = new MarkdownIt()
    *
    * md.block.ruler.before('paragraph', 'my_rule', function replace(state) {
    *   //...
    * });
    * ```
    */
    before(beforeName, ruleName, fn, options = {}) {
      const index = this.__find__(beforeName);
      if (index === -1) throw new Error(`Parser rule not found: ${beforeName}`);
      this.__rules__.splice(index, 0, {
        name: ruleName,
        enabled: true,
        fn,
        alt: options.alt || []
      });
      this.__cache__ = null;
    }
    /**
    * Add new rule to chain after one with given name. See also
    * {@link Ruler.before}, {@link Ruler.push}.
    *
    * @example
    * ```javascript
    * import MarkdownIt from 'markdown-it'
    * const md = new MarkdownIt()
    *
    * md.inline.ruler.after('text', 'my_rule', function replace(state) {
    *   //...
    * });
    * ```
    */
    after(afterName, ruleName, fn, options = {}) {
      const index = this.__find__(afterName);
      if (index === -1) throw new Error(`Parser rule not found: ${afterName}`);
      this.__rules__.splice(index + 1, 0, {
        name: ruleName,
        enabled: true,
        fn,
        alt: options.alt || []
      });
      this.__cache__ = null;
    }
    /**
    * Push new rule to the end of chain. See also
    * {@link Ruler.before}, {@link Ruler.after}.
    *
    * @example
    * ```javascript
    * import MarkdownIt from 'markdown-it'
    * const md = new MarkdownIt()
    *
    * md.core.ruler.push('my_rule', function replace(state) {
    *   //...
    * });
    * ```
    */
    push(ruleName, fn, options = {}) {
      this.__rules__.push({
        name: ruleName,
        enabled: true,
        fn,
        alt: options.alt || []
      });
      this.__cache__ = null;
    }
    /**
    * Enable rules with given names. If any rule name not found - throw Error.
    * Errors can be disabled by second param.
    *
    * See also {@link Ruler.disable}, {@link Ruler.enableOnly}.
    *
    * Returns list of found rule names (if no exception happened).
    */
    enable(list2, ignoreInvalid = false) {
      if (!Array.isArray(list2)) list2 = [list2];
      const result = [];
      list2.forEach((name) => {
        const idx = this.__find__(name);
        if (idx < 0) {
          if (ignoreInvalid) return;
          throw new Error(`Rules manager: invalid rule name ${name}`);
        }
        this.__rules__[idx].enabled = true;
        result.push(name);
      });
      this.__cache__ = null;
      return result;
    }
    /**
    * Enable rules with given names, and disable everything else. If any rule name
    * not found - throw Error. Errors can be disabled by second param.
    *
    * See also {@link Ruler.disable}, {@link Ruler.enable}.
    */
    enableOnly(list2, ignoreInvalid = false) {
      if (!Array.isArray(list2)) list2 = [list2];
      this.__rules__.forEach((rule) => {
        rule.enabled = false;
      });
      this.enable(list2, ignoreInvalid);
    }
    /**
    * Disable rules with given names. If any rule name not found - throw Error.
    * Errors can be disabled by second param.
    *
    * See also {@link Ruler.enable}, {@link Ruler.enableOnly}.
    *
    * Returns list of found rule names (if no exception happened).
    */
    disable(list2, ignoreInvalid = false) {
      if (!Array.isArray(list2)) list2 = [list2];
      const result = [];
      list2.forEach((name) => {
        const idx = this.__find__(name);
        if (idx < 0) {
          if (ignoreInvalid) return;
          throw new Error(`Rules manager: invalid rule name ${name}`);
        }
        this.__rules__[idx].enabled = false;
        result.push(name);
      });
      this.__cache__ = null;
      return result;
    }
    /**
    * Return array of active functions (rules) for given chain name. It analyzes
    * rules configuration, compiles caches if not exists and returns result.
    *
    * Default chain name is `''` (empty string). It can't be skipped. That's
    * done intentionally, to keep signature monomorphic for high speed.
    */
    getRules(chainName) {
      if (!this.__cache__) this.__compile__();
      return this.__cache__[chainName] || [];
    }
  };
  var default_rules = {};
  default_rules.code_inline = function(tokens, idx, options, env, slf) {
    const token = tokens[idx];
    return `<code${slf.renderAttrs(token)}>${escapeHtml(token.content)}</code>`;
  };
  default_rules.code_block = function(tokens, idx, options, env, slf) {
    const token = tokens[idx];
    return `<pre${slf.renderAttrs(token)}><code>${escapeHtml(tokens[idx].content)}</code></pre>
`;
  };
  default_rules.fence = function(tokens, idx, options, env, slf) {
    const token = tokens[idx];
    const info = token.info ? unescapeAll(token.info).trim() : "";
    let langName = "";
    let langAttrs = "";
    if (info) {
      const arr = info.split(/(\s+)/g);
      langName = arr[0];
      langAttrs = arr.slice(2).join("");
    }
    let highlighted;
    if (options.highlight) highlighted = options.highlight(token.content, langName, langAttrs) || escapeHtml(token.content);
    else highlighted = escapeHtml(token.content);
    if (highlighted.indexOf("<pre") === 0) return highlighted + "\n";
    if (info) {
      const i = token.attrIndex("class");
      const tmpAttrs = token.attrs ? token.attrs.slice() : [];
      if (i < 0) tmpAttrs.push(["class", `${options.langPrefix}${langName}`]);
      else {
        tmpAttrs[i] = [tmpAttrs[i][0], tmpAttrs[i][1]];
        tmpAttrs[i][1] += ` ${options.langPrefix}${langName}`;
      }
      const tmpToken = { attrs: tmpAttrs };
      return `<pre><code${slf.renderAttrs(tmpToken)}>${highlighted}</code></pre>
`;
    }
    return `<pre><code${slf.renderAttrs(token)}>${highlighted}</code></pre>
`;
  };
  default_rules.image = function(tokens, idx, options, env, slf) {
    const token = tokens[idx];
    token.attrs[token.attrIndex("alt")][1] = slf.renderInlineAsText(token.children, options, env);
    return slf.renderToken(tokens, idx, options);
  };
  default_rules.hardbreak = function(tokens, idx, options) {
    return options.xhtmlOut ? "<br />\n" : "<br>\n";
  };
  default_rules.softbreak = function(tokens, idx, options) {
    return options.breaks ? options.xhtmlOut ? "<br />\n" : "<br>\n" : "\n";
  };
  default_rules.text = function(tokens, idx) {
    return escapeHtml(tokens[idx].content);
  };
  default_rules.html_block = function(tokens, idx) {
    return tokens[idx].content;
  };
  default_rules.html_inline = function(tokens, idx) {
    return tokens[idx].content;
  };
  var Renderer = class {
    constructor() {
      _defineProperty(
        this,
        /**
        * Contains render rules for tokens. Can be updated and extended.
        *
        * See [source code](https://github.com/markdown-it/markdown-it/blob/master/src/renderer.ts)
        * for more details and examples.
        *
        * @example Custom render rules
        * ```javascript
        * import MarkdownIt from 'markdown-it'
        * const md = new MarkdownIt()
        *
        * md.renderer.rules.strong_open  = function () { return '<b>'; };
        * md.renderer.rules.strong_close = function () { return '</b>'; };
        *
        * const result = md.renderInline(...);
        * ```
        *
        * @example Each rule is called as independent static function with fixed signature
        * ```javascript
        * function my_token_render(tokens, idx, options, env, renderer) {
        *   // ...
        *   return renderedHTML;
        * }
        * ```
        */
        "rules",
        Object.assign({}, default_rules)
      );
    }
    /**
    * Render token attributes to string.
    */
    renderAttrs(token) {
      let i, l, result;
      if (!token.attrs) return "";
      result = "";
      for (i = 0, l = token.attrs.length; i < l; i++) result += ` ${escapeHtml(token.attrs[i][0])}="${escapeHtml(String(token.attrs[i][1]))}"`;
      return result;
    }
    /**
    * Default token renderer. Can be overriden by custom function
    * in {@link Renderer.rules}.
    */
    renderToken(tokens, idx, options) {
      const token = tokens[idx];
      let result = "";
      if (token.hidden) return "";
      let prev = idx - 1;
      while (prev >= 0 && tokens[prev].hidden && tokens[prev].nesting === 0) prev--;
      if (token.block && token.nesting !== -1 && prev >= 0 && tokens[prev].hidden && tokens[prev].nesting === -1) result += "\n";
      result += (token.nesting === -1 ? "</" : "<") + token.tag;
      result += this.renderAttrs(token);
      if (token.nesting === 0 && options.xhtmlOut) result += " /";
      let needLf = false;
      if (token.block) {
        needLf = true;
        if (token.nesting === 1) {
          let next = idx + 1;
          while (next < tokens.length && tokens[next].hidden && tokens[next].nesting === 0) next++;
          if (next < tokens.length) {
            const nextToken = tokens[next];
            if (nextToken.type === "inline" || nextToken.hidden) needLf = false;
            else if (nextToken.nesting === -1 && nextToken.tag === token.tag) needLf = false;
          }
        }
      }
      result += needLf ? ">\n" : ">";
      return result;
    }
    /**
    * The same as {@link Renderer.render}, but for single token of `inline` type.
    */
    renderInline(tokens, options, env) {
      let result = "";
      const rules = this.rules;
      for (let i = 0, len = tokens.length; i < len; i++) {
        const type = tokens[i].type;
        if (typeof rules[type] !== "undefined") result += rules[type](tokens, i, options, env, this);
        else result += this.renderToken(tokens, i, options);
      }
      return result;
    }
    /**
    * Special kludge for image `alt` attributes to conform CommonMark spec.
    * Don't try to use it! Spec requires to show `alt` content with stripped markup,
    * instead of simple escaping.
    */
    renderInlineAsText(tokens, options, env) {
      let result = "";
      for (let i = 0, len = tokens.length; i < len; i++) switch (tokens[i].type) {
        case "text":
        case "code_inline":
          result += tokens[i].content;
          break;
        case "image":
          result += this.renderInlineAsText(tokens[i].children, options, env);
          break;
        case "html_inline":
        case "html_block":
          result += tokens[i].content;
          break;
        case "softbreak":
        case "hardbreak":
          result += "\n";
      }
      return result;
    }
    /**
    * Takes token stream and generates HTML. Probably, you will never need to call
    * this method directly.
    */
    render(tokens, options, env) {
      let result = "";
      const rules = this.rules;
      for (let i = 0, len = tokens.length; i < len; i++) {
        const type = tokens[i].type;
        if (type === "inline") result += this.renderInline(tokens[i].children, options, env);
        else if (typeof rules[type] !== "undefined") result += rules[type](tokens, i, options, env, this);
        else result += this.renderToken(tokens, i, options);
      }
      return result;
    }
  };
  var StateCore = class {
    constructor(src, md, env) {
      _defineProperty(this, "tokens", []);
      _defineProperty(this, "inlineMode", false);
      _defineProperty(this, "Token", Token);
      this.src = src;
      this.env = env;
      this.md = md;
    }
  };
  var UNNORMALIZED_NEWLINE_RE = /\r\n?/g;
  var NULL_RE = /\0/g;
  function normalize(state2) {
    let str = state2.src;
    if (str.indexOf("\r") >= 0) str = str.replace(UNNORMALIZED_NEWLINE_RE, "\n");
    if (str.indexOf("\0") >= 0) str = str.replace(NULL_RE, "\uFFFD");
    state2.src = str;
  }
  function block(state2) {
    let token;
    if (state2.inlineMode) {
      token = new state2.Token("inline", "", 0);
      token.content = state2.src;
      token.map = [0, 1];
      token.children = [];
      state2.tokens.push(token);
    } else state2.md.block.parse(state2.src, state2.md, state2.env, state2.tokens);
  }
  function strip_references(state2) {
    const tokens = state2.tokens;
    let last = 0;
    for (let curr = 0; curr < tokens.length; curr++) {
      if (tokens[curr].type === "reference_definition") continue;
      if (curr !== last) tokens[last] = tokens[curr];
      last++;
    }
    if (tokens.length !== last) tokens.length = last;
  }
  function inline(state2) {
    var _state$env;
    const tokens = state2.tokens;
    if ((_state$env = state2.env) === null || _state$env === void 0 ? void 0 : _state$env.references) state2.env.referenceBudget = Math.max(1e5, state2.src.length);
    for (let i = 0, l = tokens.length; i < l; i++) {
      const tok = tokens[i];
      if (tok.type === "inline") state2.md.inline.parse(tok.content, state2.md, state2.env, tok.children);
    }
  }
  function isLinkOpen$1(str) {
    return /^<a[>\s]/i.test(str);
  }
  function isLinkClose$1(str) {
    return /^<\/a\s*>/i.test(str);
  }
  function linkify$1(state2) {
    const blockTokens = state2.tokens;
    if (!state2.md.options.linkify) return;
    for (let j = 0, l = blockTokens.length; j < l; j++) {
      if (blockTokens[j].type !== "inline" || !state2.md.linkify.test(blockTokens[j].content)) continue;
      const tokens = blockTokens[j].children;
      const replacements = [];
      let htmlLinkLevel = 0;
      for (let i = tokens.length - 1; i >= 0; i--) {
        const currentToken = tokens[i];
        if (currentToken.type === "link_close") {
          i--;
          while (tokens[i].level !== currentToken.level && tokens[i].type !== "link_open") i--;
          continue;
        }
        if (currentToken.type === "html_inline") {
          if (isLinkOpen$1(currentToken.content) && htmlLinkLevel > 0) htmlLinkLevel--;
          if (isLinkClose$1(currentToken.content)) htmlLinkLevel++;
        }
        if (htmlLinkLevel > 0) continue;
        if (currentToken.type === "text" && state2.md.linkify.test(currentToken.content)) {
          const text2 = currentToken.content;
          let links = state2.md.linkify.match(text2);
          const nodes = [];
          let level = currentToken.level;
          let lastPos = 0;
          if (links.length > 0 && links[0].index === 0 && i > 0 && tokens[i - 1].type === "text_special") links = links.slice(1);
          for (let ln = 0; ln < links.length; ln++) {
            const url = links[ln].url;
            const fullUrl = state2.md.normalizeLink(url);
            if (!state2.md.validateLink(fullUrl)) continue;
            let urlText = links[ln].text;
            if (!links[ln].schema) urlText = state2.md.normalizeLinkText(`http://${urlText}`).replace(/^http:\/\//, "");
            else if (links[ln].schema === "mailto:" && !/^mailto:/i.test(urlText)) urlText = state2.md.normalizeLinkText(`mailto:${urlText}`).replace(/^mailto:/, "");
            else urlText = state2.md.normalizeLinkText(urlText);
            const pos = links[ln].index;
            if (pos > lastPos) {
              const token = new state2.Token("text", "", 0);
              token.content = text2.slice(lastPos, pos);
              token.level = level;
              nodes.push(token);
            }
            const token_o = new state2.Token("link_open", "a", 1);
            token_o.attrs = [["href", fullUrl]];
            token_o.level = level++;
            token_o.markup = "linkify";
            token_o.info = "auto";
            nodes.push(token_o);
            const token_t = new state2.Token("text", "", 0);
            token_t.content = urlText;
            token_t.level = level;
            nodes.push(token_t);
            const token_c = new state2.Token("link_close", "a", -1);
            token_c.level = --level;
            token_c.markup = "linkify";
            token_c.info = "auto";
            nodes.push(token_c);
            lastPos = links[ln].lastIndex;
          }
          if (lastPos < text2.length) {
            const token = new state2.Token("text", "", 0);
            token.content = text2.slice(lastPos);
            token.level = level;
            nodes.push(token);
          }
          replacements.push({
            index: i,
            nodes
          });
        }
      }
      if (replacements.length > 0) {
        let newTokensLength = tokens.length;
        for (const replacement of replacements) newTokensLength += replacement.nodes.length - 1;
        const newTokens = new Array(newTokensLength);
        let replacementIndex = 0;
        let newTokenIndex = 0;
        replacements.reverse();
        for (let i = 0; i < tokens.length; i++) {
          const replacement = replacements[replacementIndex];
          if ((replacement === null || replacement === void 0 ? void 0 : replacement.index) === i) {
            for (const node of replacement.nodes) newTokens[newTokenIndex++] = node;
            replacementIndex++;
          } else newTokens[newTokenIndex++] = tokens[i];
        }
        blockTokens[j].children = newTokens;
      }
    }
  }
  var RARE_RE = /\+-|\.\.|\?\?\?\?|!!!!|,,|--/;
  var SCOPED_ABBR_TEST_RE = /\((c|tm|r)\)/i;
  var SCOPED_ABBR_RE = /\((c|tm|r)\)/gi;
  var SCOPED_ABBR = {
    c: "\xA9",
    r: "\xAE",
    tm: "\u2122"
  };
  function replaceFn(match, name) {
    return SCOPED_ABBR[name.toLowerCase()];
  }
  function replace_scoped(inlineTokens) {
    let inside_autolink = 0;
    for (let i = inlineTokens.length - 1; i >= 0; i--) {
      const token = inlineTokens[i];
      if (token.type === "text" && !inside_autolink) token.content = token.content.replace(SCOPED_ABBR_RE, replaceFn);
      if (token.type === "link_open" && token.info === "auto") inside_autolink--;
      if (token.type === "link_close" && token.info === "auto") inside_autolink++;
    }
  }
  function replace_rare(inlineTokens) {
    let inside_autolink = 0;
    for (let i = inlineTokens.length - 1; i >= 0; i--) {
      const token = inlineTokens[i];
      if (token.type === "text" && !inside_autolink) {
        if (RARE_RE.test(token.content)) token.content = token.content.replace(/\+-/g, "\xB1").replace(/\.{2,}/g, "\u2026").replace(/([?!])…/g, "$1..").replace(/([?!]){4,}/g, "$1$1$1").replace(/,{2,}/g, ",").replace(/(^|[^-])---(?=[^-]|$)/gm, "$1\u2014").replace(/(^|\s)--(?=\s|$)/gm, "$1\u2013").replace(/(^|[^-\s])--(?=[^-\s]|$)/gm, "$1\u2013");
      }
      if (token.type === "link_open" && token.info === "auto") inside_autolink--;
      if (token.type === "link_close" && token.info === "auto") inside_autolink++;
    }
  }
  function replace(state2) {
    let blkIdx;
    if (!state2.md.options.typographer) return;
    for (blkIdx = state2.tokens.length - 1; blkIdx >= 0; blkIdx--) {
      if (state2.tokens[blkIdx].type !== "inline") continue;
      if (SCOPED_ABBR_TEST_RE.test(state2.tokens[blkIdx].content)) replace_scoped(state2.tokens[blkIdx].children);
      if (RARE_RE.test(state2.tokens[blkIdx].content)) replace_rare(state2.tokens[blkIdx].children);
    }
  }
  var QUOTE_TEST_RE = /['"]/;
  var QUOTE_RE = /['"]/g;
  var APOSTROPHE = "\u2019";
  var MAX_OPENERS = 1e3;
  function truncateStack(stack, heads, length) {
    while (stack.length > length) {
      const item = stack.pop();
      if (item.isSingleQuote) heads.single = item.prevSameQuoteIdx;
      else heads.double = item.prevSameQuoteIdx;
    }
  }
  function addReplacement(replacements, tokenIdx, pos, ch) {
    if (!replacements[tokenIdx]) replacements[tokenIdx] = [];
    replacements[tokenIdx].push({
      pos,
      ch
    });
  }
  function applyReplacements(str, replacements) {
    let result = "";
    let lastPos = 0;
    replacements.sort((a, b) => a.pos - b.pos);
    for (let i = 0; i < replacements.length; i++) {
      const replacement = replacements[i];
      result += str.slice(lastPos, replacement.pos) + replacement.ch;
      lastPos = replacement.pos + 1;
    }
    return result + str.slice(lastPos);
  }
  function process_inlines(tokens, state2) {
    let j;
    const stack = [];
    const heads = {
      single: -1,
      double: -1
    };
    const replacements = {};
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      const thisLevel = tokens[i].level;
      for (j = stack.length - 1; j >= 0; j--) if (stack[j].level <= thisLevel) break;
      truncateStack(stack, heads, j + 1);
      if (token.type !== "text") continue;
      const text2 = token.content;
      let pos = 0;
      const max = text2.length;
      OUTER: while (pos < max) {
        QUOTE_RE.lastIndex = pos;
        const t = QUOTE_RE.exec(text2);
        if (!t) break;
        let canOpen = true;
        let canClose = true;
        pos = t.index + 1;
        const isSingle = t[0] === "'";
        let lastChar = 32;
        if (t.index - 1 >= 0) lastChar = text2.charCodeAt(t.index - 1);
        else for (j = i - 1; j >= 0; j--) {
          if (tokens[j].type === "softbreak" || tokens[j].type === "hardbreak") break;
          if (!tokens[j].content) continue;
          lastChar = tokens[j].content.charCodeAt(tokens[j].content.length - 1);
          break;
        }
        let nextChar = 32;
        if (pos < max) nextChar = text2.charCodeAt(pos);
        else for (j = i + 1; j < tokens.length; j++) {
          if (tokens[j].type === "softbreak" || tokens[j].type === "hardbreak") break;
          if (!tokens[j].content) continue;
          nextChar = tokens[j].content.charCodeAt(0);
          break;
        }
        const isLastPunctChar = isPunctCharCode(lastChar);
        const isNextPunctChar = isPunctCharCode(nextChar);
        const isLastWhiteSpace = isWhiteSpace(lastChar);
        const isNextWhiteSpace = isWhiteSpace(nextChar);
        if (isNextWhiteSpace) canOpen = false;
        else if (isNextPunctChar) {
          if (!(isLastWhiteSpace || isLastPunctChar)) canOpen = false;
        }
        if (isLastWhiteSpace) canClose = false;
        else if (isLastPunctChar) {
          if (!(isNextWhiteSpace || isNextPunctChar)) canClose = false;
        }
        if (nextChar === 34 && t[0] === '"') {
          if (lastChar >= 48 && lastChar <= 57) canClose = canOpen = false;
        }
        if (canOpen && canClose) {
          canOpen = isLastPunctChar;
          canClose = isNextPunctChar;
        }
        if (!canOpen && !canClose) {
          if (isSingle) addReplacement(replacements, i, t.index, APOSTROPHE);
          continue;
        }
        if (canClose) {
          j = isSingle ? heads.single : heads.double;
          if (j >= 0 && stack[j].level === thisLevel) {
            const item = stack[j];
            let openQuote;
            let closeQuote;
            if (isSingle) {
              openQuote = state2.md.options.quotes[2];
              closeQuote = state2.md.options.quotes[3];
            } else {
              openQuote = state2.md.options.quotes[0];
              closeQuote = state2.md.options.quotes[1];
            }
            addReplacement(replacements, i, t.index, closeQuote);
            addReplacement(replacements, item.tokenIdx, item.contentPos, openQuote);
            truncateStack(stack, heads, j);
            continue OUTER;
          }
        }
        if (canOpen) {
          if (stack.length >= MAX_OPENERS) return;
          stack.push({
            tokenIdx: i,
            contentPos: t.index,
            isSingleQuote: isSingle,
            level: thisLevel,
            prevSameQuoteIdx: isSingle ? heads.single : heads.double
          });
          if (isSingle) heads.single = stack.length - 1;
          else heads.double = stack.length - 1;
        } else if (canClose && isSingle) addReplacement(replacements, i, t.index, APOSTROPHE);
      }
    }
    Object.keys(replacements).forEach(function(tokenIdx) {
      const idx = Number(tokenIdx);
      tokens[idx].content = applyReplacements(tokens[idx].content, replacements[tokenIdx]);
    });
  }
  function smartquotes(state2) {
    if (!state2.md.options.typographer) return;
    for (let blkIdx = state2.tokens.length - 1; blkIdx >= 0; blkIdx--) {
      if (state2.tokens[blkIdx].type !== "inline" || !QUOTE_TEST_RE.test(state2.tokens[blkIdx].content)) continue;
      process_inlines(state2.tokens[blkIdx].children, state2);
    }
  }
  function join_alt(tokens) {
    let curr, last;
    const max = tokens.length;
    for (curr = 0; curr < max; curr++) if (tokens[curr].type === "text_special") tokens[curr].type = "text";
    for (curr = last = 0; curr < max; curr++) if (tokens[curr].type === "text" && curr + 1 < max && tokens[curr + 1].type === "text") tokens[curr + 1].content = tokens[curr].content + tokens[curr + 1].content;
    else {
      if (curr !== last) tokens[last] = tokens[curr];
      last++;
    }
    if (curr !== last) tokens.length = last;
  }
  function text_join(state2) {
    let curr, last;
    const blockTokens = state2.tokens;
    const l = blockTokens.length;
    for (let j = 0; j < l; j++) {
      if (blockTokens[j].type !== "inline") continue;
      const tokens = blockTokens[j].children;
      const max = tokens.length;
      for (curr = 0; curr < max; curr++) {
        if (tokens[curr].type === "text_special") tokens[curr].type = "text";
        if (tokens[curr].children) join_alt(tokens[curr].children);
      }
      for (curr = last = 0; curr < max; curr++) if (tokens[curr].type === "text" && curr + 1 < max && tokens[curr + 1].type === "text") tokens[curr + 1].content = tokens[curr].content + tokens[curr + 1].content;
      else {
        if (curr !== last) tokens[last] = tokens[curr];
        last++;
      }
      if (curr !== last) tokens.length = last;
    }
  }
  var _rules$2 = [
    ["normalize", normalize],
    ["block", block],
    ["strip_references", strip_references],
    ["inline", inline],
    ["linkify", linkify$1],
    ["replacements", replace],
    ["smartquotes", smartquotes],
    ["text_join", text_join]
  ];
  var ParserCore = class {
    constructor() {
      _defineProperty(
        this,
        /**
        * {@link Ruler} instance. Keep configuration of core rules.
        */
        "ruler",
        new Ruler()
      );
      _defineProperty(this, "State", StateCore);
      for (let i = 0; i < _rules$2.length; i++) this.ruler.push(_rules$2[i][0], _rules$2[i][1]);
    }
    /**
    * Executes core chain rules.
    */
    process(state2) {
      const rules = this.ruler.getRules("");
      for (let i = 0, l = rules.length; i < l; i++) rules[i](state2);
    }
  };
  var StateBlock = class {
    constructor(src, md, env, tokens) {
      _defineProperty(this, "bMarks", []);
      _defineProperty(this, "eMarks", []);
      _defineProperty(this, "tShift", []);
      _defineProperty(this, "sCount", []);
      _defineProperty(this, "bsCount", []);
      _defineProperty(this, "blkIndent", 0);
      _defineProperty(this, "line", 0);
      _defineProperty(this, "lineMax", 0);
      _defineProperty(this, "tight", false);
      _defineProperty(this, "listIndent", -1);
      _defineProperty(this, "afterReference", false);
      _defineProperty(this, "parentType", "root");
      _defineProperty(this, "level", 0);
      _defineProperty(this, "Token", Token);
      this.src = src;
      this.md = md;
      this.env = env;
      this.tokens = tokens;
      const s = this.src;
      for (let start = 0, pos = 0, indent = 0, offset = 0, len = s.length, indent_found = false; pos < len; pos++) {
        const ch = s.charCodeAt(pos);
        if (!indent_found) {
          if (isSpace(ch)) {
            indent++;
            if (ch === 9) offset += 4 - offset % 4;
            else offset++;
            continue;
          } else indent_found = true;
        }
        if (ch === 10 || pos === len - 1) {
          if (ch !== 10) pos++;
          this.bMarks.push(start);
          this.eMarks.push(pos);
          this.tShift.push(indent);
          this.sCount.push(offset);
          this.bsCount.push(0);
          indent_found = false;
          indent = 0;
          offset = 0;
          start = pos + 1;
        }
      }
      this.bMarks.push(s.length);
      this.eMarks.push(s.length);
      this.tShift.push(0);
      this.sCount.push(0);
      this.bsCount.push(0);
      this.lineMax = this.bMarks.length - 1;
    }
    push(type, tag, nesting) {
      const token = new Token(type, tag, nesting);
      token.block = true;
      if (nesting < 0) this.level--;
      token.level = this.level;
      if (nesting > 0) this.level++;
      this.tokens.push(token);
      return token;
    }
    isEmpty(line) {
      return this.bMarks[line] + this.tShift[line] >= this.eMarks[line];
    }
    skipEmptyLines(from) {
      for (let max = this.lineMax; from < max; from++) if (this.bMarks[from] + this.tShift[from] < this.eMarks[from]) break;
      return from;
    }
    skipSpaces(pos) {
      for (let max = this.src.length; pos < max; pos++) if (!isSpace(this.src.charCodeAt(pos))) break;
      return pos;
    }
    skipSpacesBack(pos, min) {
      if (pos <= min) return pos;
      while (pos > min) if (!isSpace(this.src.charCodeAt(--pos))) return pos + 1;
      return pos;
    }
    skipChars(pos, code2) {
      for (let max = this.src.length; pos < max; pos++) if (this.src.charCodeAt(pos) !== code2) break;
      return pos;
    }
    skipCharsBack(pos, code2, min) {
      if (pos <= min) return pos;
      while (pos > min) if (code2 !== this.src.charCodeAt(--pos)) return pos + 1;
      return pos;
    }
    getLines(begin, end, indent, keepLastLF) {
      if (begin >= end) return "";
      const queue = new Array(end - begin);
      for (let i = 0, line = begin; line < end; line++, i++) {
        let lineIndent = 0;
        const lineStart = this.bMarks[line];
        let first = lineStart;
        let last;
        if (line + 1 < end || keepLastLF) last = this.eMarks[line] + 1;
        else last = this.eMarks[line];
        while (first < last && lineIndent < indent) {
          const ch = this.src.charCodeAt(first);
          if (isSpace(ch)) {
            if (ch === 9) lineIndent += 4 - (lineIndent + this.bsCount[line]) % 4;
            else lineIndent++;
          } else if (first - lineStart < this.tShift[line]) lineIndent++;
          else break;
          first++;
        }
        if (lineIndent > indent) queue[i] = new Array(lineIndent - indent + 1).join(" ") + this.src.slice(first, last);
        else queue[i] = this.src.slice(first, last);
      }
      return queue.join("");
    }
  };
  function getLine(state2, line) {
    const pos = state2.bMarks[line] + state2.tShift[line];
    const max = state2.eMarks[line];
    return state2.src.slice(pos, max);
  }
  function escapedSplit(str) {
    const result = [];
    const max = str.length;
    let pos = 0;
    let ch = str.charCodeAt(pos);
    let isEscaped = false;
    let lastPos = 0;
    let current = "";
    while (pos < max) {
      if (ch === 124) {
        if (!isEscaped) {
          result.push(current + str.substring(lastPos, pos));
          current = "";
          lastPos = pos + 1;
        } else {
          current += str.substring(lastPos, pos - 1);
          lastPos = pos;
        }
      }
      isEscaped = ch === 92;
      pos++;
      ch = str.charCodeAt(pos);
    }
    result.push(current + str.substring(lastPos));
    return result;
  }
  function table(state2, startLine, endLine, silent) {
    var _state$env, _state$env2, _state$env2$tableCell;
    if (state2.afterReference && !silent) return false;
    if (startLine + 2 > endLine) return false;
    let nextLine = startLine + 1;
    if (state2.sCount[nextLine] < state2.blkIndent) return false;
    if (state2.sCount[nextLine] - state2.blkIndent >= 4) return false;
    let pos = state2.bMarks[nextLine] + state2.tShift[nextLine];
    if (pos >= state2.eMarks[nextLine]) return false;
    const firstCh = state2.src.charCodeAt(pos++);
    if (firstCh !== 124 && firstCh !== 45 && firstCh !== 58) return false;
    if (pos >= state2.eMarks[nextLine]) return false;
    const secondCh = state2.src.charCodeAt(pos++);
    if (secondCh !== 124 && secondCh !== 45 && secondCh !== 58 && !isSpace(secondCh)) return false;
    if (firstCh === 45 && isSpace(secondCh)) return false;
    while (pos < state2.eMarks[nextLine]) {
      const ch = state2.src.charCodeAt(pos);
      if (ch !== 124 && ch !== 45 && ch !== 58 && !isSpace(ch)) return false;
      pos++;
    }
    let lineText = getLine(state2, startLine + 1);
    let columns = lineText.split("|");
    const aligns = [];
    for (let i = 0; i < columns.length; i++) {
      const t = columns[i].trim();
      if (!t) {
        if (i === 0 || i === columns.length - 1) continue;
        else return false;
      }
      if (!/^:?-+:?$/.test(t)) return false;
      if (t.charCodeAt(t.length - 1) === 58) aligns.push(t.charCodeAt(0) === 58 ? "center" : "right");
      else if (t.charCodeAt(0) === 58) aligns.push("left");
      else aligns.push("");
    }
    lineText = getLine(state2, startLine).trim();
    if (lineText.indexOf("|") === -1) return false;
    if (state2.sCount[startLine] - state2.blkIndent >= 4) return false;
    columns = escapedSplit(lineText);
    if (columns.length && columns[0] === "") columns.shift();
    if (columns.length && columns[columns.length - 1] === "") columns.pop();
    const columnCount = columns.length;
    if (columnCount === 0 || columnCount !== aligns.length) return false;
    if (silent) return true;
    (_state$env = state2.env) !== null && _state$env !== void 0 || (state2.env = {});
    (_state$env2$tableCell = (_state$env2 = state2.env).tableCellBudget) !== null && _state$env2$tableCell !== void 0 || (_state$env2.tableCellBudget = 1e5);
    const oldParentType = state2.parentType;
    state2.parentType = "table";
    const terminatorRules = state2.md.block.ruler.getRules("blockquote");
    const token_to = state2.push("table_open", "table", 1);
    const tableLines = [startLine, 0];
    token_to.map = tableLines;
    const token_tho = state2.push("thead_open", "thead", 1);
    token_tho.map = [startLine, startLine + 1];
    const token_htro = state2.push("tr_open", "tr", 1);
    token_htro.map = [startLine, startLine + 1];
    for (let i = 0; i < columns.length; i++) {
      const token_ho = state2.push("th_open", "th", 1);
      if (aligns[i]) token_ho.attrs = [["style", `text-align:${aligns[i]}`]];
      const token_il = state2.push("inline", "", 0);
      token_il.content = columns[i].trim();
      token_il.children = [];
      state2.push("th_close", "th", -1);
    }
    state2.push("tr_close", "tr", -1);
    state2.push("thead_close", "thead", -1);
    let tbodyLines;
    for (nextLine = startLine + 2; nextLine < endLine; nextLine++) {
      if (state2.sCount[nextLine] < state2.blkIndent) break;
      let terminate = false;
      for (let i = 0, l = terminatorRules.length; i < l; i++) if (terminatorRules[i](state2, nextLine, endLine, true)) {
        terminate = true;
        break;
      }
      if (terminate) break;
      lineText = getLine(state2, nextLine).trim();
      if (!lineText) break;
      if (state2.sCount[nextLine] - state2.blkIndent >= 4) break;
      columns = escapedSplit(lineText);
      if (columns.length && columns[0] === "") columns.shift();
      if (columns.length && columns[columns.length - 1] === "") columns.pop();
      const missingCells = Math.max(0, columnCount - columns.length);
      if (missingCells > state2.env.tableCellBudget) break;
      state2.env.tableCellBudget -= missingCells;
      if (nextLine === startLine + 2) {
        const token_tbo = state2.push("tbody_open", "tbody", 1);
        token_tbo.map = tbodyLines = [startLine + 2, 0];
      }
      const token_tro = state2.push("tr_open", "tr", 1);
      token_tro.map = [nextLine, nextLine + 1];
      for (let i = 0; i < columnCount; i++) {
        const token_tdo = state2.push("td_open", "td", 1);
        if (aligns[i]) token_tdo.attrs = [["style", `text-align:${aligns[i]}`]];
        const token_il = state2.push("inline", "", 0);
        token_il.content = columns[i] ? columns[i].trim() : "";
        token_il.children = [];
        state2.push("td_close", "td", -1);
      }
      state2.push("tr_close", "tr", -1);
    }
    if (tbodyLines) {
      state2.push("tbody_close", "tbody", -1);
      tbodyLines[1] = nextLine;
    }
    state2.push("table_close", "table", -1);
    tableLines[1] = nextLine;
    state2.parentType = oldParentType;
    state2.line = nextLine;
    return true;
  }
  function code(state2, startLine, endLine, silent) {
    if (state2.afterReference && !silent) return false;
    if (state2.sCount[startLine] - state2.blkIndent < 4) return false;
    let nextLine = startLine + 1;
    let last = nextLine;
    while (nextLine < endLine) {
      if (state2.isEmpty(nextLine)) {
        nextLine++;
        continue;
      }
      if (state2.sCount[nextLine] - state2.blkIndent >= 4) {
        nextLine++;
        last = nextLine;
        continue;
      }
      break;
    }
    state2.line = last;
    const token = state2.push("code_block", "code", 0);
    token.content = state2.getLines(startLine, last, 4 + state2.blkIndent, false) + "\n";
    token.map = [startLine, state2.line];
    return true;
  }
  function fence(state2, startLine, endLine, silent) {
    if (state2.afterReference && !silent) return false;
    let pos = state2.bMarks[startLine] + state2.tShift[startLine];
    let max = state2.eMarks[startLine];
    if (state2.sCount[startLine] - state2.blkIndent >= 4) return false;
    if (pos + 3 > max) return false;
    const marker = state2.src.charCodeAt(pos);
    if (marker !== 126 && marker !== 96) return false;
    let mem2 = pos;
    pos = state2.skipChars(pos, marker);
    let len = pos - mem2;
    if (len < 3) return false;
    const markup = state2.src.slice(mem2, pos);
    const params = state2.src.slice(pos, max);
    if (marker === 96) {
      if (params.indexOf(String.fromCharCode(marker)) >= 0) return false;
    }
    if (silent) return true;
    let nextLine = startLine;
    let haveEndMarker = false;
    for (; ; ) {
      nextLine++;
      if (nextLine >= endLine) break;
      pos = mem2 = state2.bMarks[nextLine] + state2.tShift[nextLine];
      max = state2.eMarks[nextLine];
      if (pos < max && state2.sCount[nextLine] < state2.blkIndent) break;
      if (state2.src.charCodeAt(pos) !== marker) continue;
      if (state2.sCount[nextLine] - state2.blkIndent >= 4) continue;
      pos = state2.skipChars(pos, marker);
      if (pos - mem2 < len) continue;
      pos = state2.skipSpaces(pos);
      if (pos < max) continue;
      haveEndMarker = true;
      break;
    }
    len = state2.sCount[startLine];
    state2.line = nextLine + (haveEndMarker ? 1 : 0);
    const token = state2.push("fence", "code", 0);
    token.info = params;
    token.content = state2.getLines(startLine + 1, nextLine, len, true);
    token.markup = markup;
    token.map = [startLine, state2.line];
    return true;
  }
  function blockquote(state2, startLine, endLine, silent) {
    let pos = state2.bMarks[startLine] + state2.tShift[startLine];
    let max = state2.eMarks[startLine];
    const oldLineMax = state2.lineMax;
    if (state2.sCount[startLine] < 0) return false;
    if (state2.sCount[startLine] - state2.blkIndent >= 4) return false;
    if (state2.src.charCodeAt(pos) !== 62) return false;
    if (silent) return true;
    const oldBMarks = [];
    const oldBSCount = [];
    const oldSCount = [];
    const oldTShift = [];
    const terminatorRules = state2.md.block.ruler.getRules("blockquote");
    const oldParentType = state2.parentType;
    state2.parentType = "blockquote";
    let lastLineEmpty = false;
    let nextLine;
    for (nextLine = startLine; nextLine < endLine; nextLine++) {
      const indent = state2.sCount[nextLine] - state2.blkIndent;
      pos = state2.bMarks[nextLine] + state2.tShift[nextLine];
      max = state2.eMarks[nextLine];
      if (pos >= max) break;
      if (state2.src.charCodeAt(pos++) === 62 && indent >= 0 && indent < 4) {
        let initial = state2.sCount[nextLine] + 1;
        let spaceAfterMarker;
        let adjustTab;
        if (state2.src.charCodeAt(pos) === 32) {
          pos++;
          initial++;
          adjustTab = false;
          spaceAfterMarker = true;
        } else if (state2.src.charCodeAt(pos) === 9) {
          spaceAfterMarker = true;
          if ((state2.bsCount[nextLine] + initial) % 4 === 3) {
            pos++;
            initial++;
            adjustTab = false;
          } else adjustTab = true;
        } else spaceAfterMarker = false;
        let offset = initial;
        oldBMarks.push(state2.bMarks[nextLine]);
        state2.bMarks[nextLine] = pos;
        while (pos < max) {
          const ch = state2.src.charCodeAt(pos);
          if (isSpace(ch)) {
            if (ch === 9) offset += 4 - (offset + state2.bsCount[nextLine] + (adjustTab ? 1 : 0)) % 4;
            else offset++;
          } else break;
          pos++;
        }
        lastLineEmpty = pos >= max;
        oldBSCount.push(state2.bsCount[nextLine]);
        state2.bsCount[nextLine] = state2.sCount[nextLine] + 1 + (spaceAfterMarker ? 1 : 0);
        oldSCount.push(state2.sCount[nextLine]);
        state2.sCount[nextLine] = offset - initial;
        oldTShift.push(state2.tShift[nextLine]);
        state2.tShift[nextLine] = pos - state2.bMarks[nextLine];
        continue;
      }
      if (lastLineEmpty) break;
      let terminate = false;
      for (let i = 0, l = terminatorRules.length; i < l; i++) if (terminatorRules[i](state2, nextLine, endLine, true)) {
        terminate = true;
        break;
      }
      if (terminate) {
        state2.lineMax = nextLine;
        if (state2.blkIndent !== 0) {
          oldBMarks.push(state2.bMarks[nextLine]);
          oldBSCount.push(state2.bsCount[nextLine]);
          oldTShift.push(state2.tShift[nextLine]);
          oldSCount.push(state2.sCount[nextLine]);
          state2.sCount[nextLine] -= state2.blkIndent;
        }
        break;
      }
      oldBMarks.push(state2.bMarks[nextLine]);
      oldBSCount.push(state2.bsCount[nextLine]);
      oldTShift.push(state2.tShift[nextLine]);
      oldSCount.push(state2.sCount[nextLine]);
      state2.sCount[nextLine] = -1;
    }
    const oldIndent = state2.blkIndent;
    state2.blkIndent = 0;
    const token_o = state2.push("blockquote_open", "blockquote", 1);
    token_o.markup = ">";
    const lines = [startLine, 0];
    token_o.map = lines;
    state2.md.block.tokenize(state2, startLine, nextLine);
    const token_c = state2.push("blockquote_close", "blockquote", -1);
    token_c.markup = ">";
    state2.lineMax = oldLineMax;
    state2.parentType = oldParentType;
    lines[1] = state2.line;
    for (let i = 0; i < oldTShift.length; i++) {
      state2.bMarks[i + startLine] = oldBMarks[i];
      state2.tShift[i + startLine] = oldTShift[i];
      state2.sCount[i + startLine] = oldSCount[i];
      state2.bsCount[i + startLine] = oldBSCount[i];
    }
    state2.blkIndent = oldIndent;
    return true;
  }
  function hr(state2, startLine, endLine, silent) {
    if (state2.afterReference && !silent) return false;
    const max = state2.eMarks[startLine];
    if (state2.sCount[startLine] - state2.blkIndent >= 4) return false;
    let pos = state2.bMarks[startLine] + state2.tShift[startLine];
    const marker = state2.src.charCodeAt(pos++);
    if (marker !== 42 && marker !== 45 && marker !== 95) return false;
    let cnt = 1;
    while (pos < max) {
      const ch = state2.src.charCodeAt(pos++);
      if (ch !== marker && !isSpace(ch)) return false;
      if (ch === marker) cnt++;
    }
    if (cnt < 3) return false;
    if (silent) return true;
    state2.line = startLine + 1;
    const token = state2.push("hr", "hr", 0);
    token.map = [startLine, state2.line];
    token.markup = Array(cnt + 1).join(String.fromCharCode(marker));
    return true;
  }
  function skipBulletListMarker(state2, startLine) {
    const max = state2.eMarks[startLine];
    let pos = state2.bMarks[startLine] + state2.tShift[startLine];
    const marker = state2.src.charCodeAt(pos++);
    if (marker !== 42 && marker !== 45 && marker !== 43) return -1;
    if (pos < max) {
      if (!isSpace(state2.src.charCodeAt(pos))) return -1;
    }
    return pos;
  }
  function skipOrderedListMarker(state2, startLine) {
    const start = state2.bMarks[startLine] + state2.tShift[startLine];
    const max = state2.eMarks[startLine];
    let pos = start;
    if (pos + 1 >= max) return -1;
    let ch = state2.src.charCodeAt(pos++);
    if (ch < 48 || ch > 57) return -1;
    for (; ; ) {
      if (pos >= max) return -1;
      ch = state2.src.charCodeAt(pos++);
      if (ch >= 48 && ch <= 57) {
        if (pos - start >= 10) return -1;
        continue;
      }
      if (ch === 41 || ch === 46) break;
      return -1;
    }
    if (pos < max) {
      ch = state2.src.charCodeAt(pos);
      if (!isSpace(ch)) return -1;
    }
    return pos;
  }
  function markTightParagraphs(state2, idx) {
    const level = state2.level + 2;
    for (let i = idx + 2, l = state2.tokens.length - 2; i < l; i++) if (state2.tokens[i].level === level && state2.tokens[i].type === "paragraph_open") {
      state2.tokens[i + 2].hidden = true;
      state2.tokens[i].hidden = true;
      i += 2;
    }
  }
  function list(state2, startLine, endLine, silent) {
    if (state2.afterReference && !silent) return false;
    let max, pos, start, token;
    let nextLine = startLine;
    let tight = true;
    if (state2.sCount[nextLine] - state2.blkIndent >= 4) return false;
    if (state2.listIndent >= 0 && state2.sCount[nextLine] - state2.listIndent >= 4 && state2.sCount[nextLine] < state2.blkIndent) return false;
    let isTerminatingParagraph = false;
    if (silent && (state2.parentType === "paragraph" || state2.parentType === "reference")) {
      if (state2.sCount[nextLine] >= state2.blkIndent) isTerminatingParagraph = true;
    }
    let isOrdered;
    let markerValue;
    let posAfterMarker;
    if ((posAfterMarker = skipOrderedListMarker(state2, nextLine)) >= 0) {
      isOrdered = true;
      start = state2.bMarks[nextLine] + state2.tShift[nextLine];
      markerValue = Number(state2.src.slice(start, posAfterMarker - 1));
      if (isTerminatingParagraph && markerValue !== 1) return false;
    } else if ((posAfterMarker = skipBulletListMarker(state2, nextLine)) >= 0) isOrdered = false;
    else return false;
    if (isTerminatingParagraph) {
      if (state2.skipSpaces(posAfterMarker) >= state2.eMarks[nextLine]) return false;
    }
    if (silent) return true;
    const markerCharCode = state2.src.charCodeAt(posAfterMarker - 1);
    const listTokIdx = state2.tokens.length;
    if (isOrdered) {
      token = state2.push("ordered_list_open", "ol", 1);
      if (markerValue !== 1) token.attrs = [["start", markerValue]];
    } else token = state2.push("bullet_list_open", "ul", 1);
    const listLines = [nextLine, 0];
    token.map = listLines;
    token.markup = String.fromCharCode(markerCharCode);
    let prevEmptyEnd = false;
    const terminatorRules = state2.md.block.ruler.getRules("list");
    const oldParentType = state2.parentType;
    state2.parentType = "list";
    while (nextLine < endLine) {
      pos = posAfterMarker;
      max = state2.eMarks[nextLine];
      const initial = state2.sCount[nextLine] + posAfterMarker - (state2.bMarks[nextLine] + state2.tShift[nextLine]);
      let offset = initial;
      while (pos < max) {
        const ch = state2.src.charCodeAt(pos);
        if (ch === 9) offset += 4 - (offset + state2.bsCount[nextLine]) % 4;
        else if (ch === 32) offset++;
        else break;
        pos++;
      }
      const contentStart = pos;
      let indentAfterMarker;
      if (contentStart >= max) indentAfterMarker = 1;
      else indentAfterMarker = offset - initial;
      if (indentAfterMarker > 4) indentAfterMarker = 1;
      const indent = initial + indentAfterMarker;
      token = state2.push("list_item_open", "li", 1);
      token.markup = String.fromCharCode(markerCharCode);
      const itemLines = [nextLine, 0];
      token.map = itemLines;
      if (isOrdered) token.info = state2.src.slice(start, posAfterMarker - 1);
      const oldTight = state2.tight;
      const oldTShift = state2.tShift[nextLine];
      const oldSCount = state2.sCount[nextLine];
      const oldListIndent = state2.listIndent;
      state2.listIndent = state2.blkIndent;
      state2.blkIndent = indent;
      state2.tight = true;
      state2.tShift[nextLine] = contentStart - state2.bMarks[nextLine];
      state2.sCount[nextLine] = offset;
      if (contentStart >= max && state2.isEmpty(nextLine + 1)) state2.line = Math.min(state2.line + 2, endLine);
      else state2.md.block.tokenize(state2, nextLine, endLine);
      if (!state2.tight || prevEmptyEnd) tight = false;
      prevEmptyEnd = state2.line - nextLine > 1 && state2.isEmpty(state2.line - 1);
      state2.blkIndent = state2.listIndent;
      state2.listIndent = oldListIndent;
      state2.tShift[nextLine] = oldTShift;
      state2.sCount[nextLine] = oldSCount;
      state2.tight = oldTight;
      token = state2.push("list_item_close", "li", -1);
      token.markup = String.fromCharCode(markerCharCode);
      nextLine = state2.line;
      itemLines[1] = nextLine;
      if (nextLine >= endLine) break;
      if (state2.sCount[nextLine] < state2.blkIndent) break;
      if (state2.sCount[nextLine] - state2.blkIndent >= 4) break;
      let terminate = false;
      for (let i = 0, l = terminatorRules.length; i < l; i++) if (terminatorRules[i](state2, nextLine, endLine, true)) {
        terminate = true;
        break;
      }
      if (terminate) break;
      if (isOrdered) {
        posAfterMarker = skipOrderedListMarker(state2, nextLine);
        if (posAfterMarker < 0) break;
        start = state2.bMarks[nextLine] + state2.tShift[nextLine];
      } else {
        posAfterMarker = skipBulletListMarker(state2, nextLine);
        if (posAfterMarker < 0) break;
      }
      if (markerCharCode !== state2.src.charCodeAt(posAfterMarker - 1)) break;
    }
    if (isOrdered) token = state2.push("ordered_list_close", "ol", -1);
    else token = state2.push("bullet_list_close", "ul", -1);
    token.markup = String.fromCharCode(markerCharCode);
    listLines[1] = nextLine;
    state2.line = nextLine;
    state2.parentType = oldParentType;
    if (tight) markTightParagraphs(state2, listTokIdx);
    return true;
  }
  var MAX_LABEL_LENGTH = 999;
  function countCodePoints(str) {
    let length = str.length;
    for (let i = 0; i < str.length - 1; i++) {
      const high = str.charCodeAt(i);
      if (high < 55296 || high > 56319) continue;
      const low = str.charCodeAt(i + 1);
      if (low >= 56320 && low <= 57343) {
        length--;
        i++;
      }
    }
    return length;
  }
  function lineEnd(state2, line) {
    return Math.min(state2.eMarks[line] + 1, state2.src.length);
  }
  function getNextLinePos(state2, nextLine) {
    const endLine = state2.lineMax;
    if (nextLine >= endLine || state2.isEmpty(nextLine)) return -1;
    let isContinuation = false;
    if (state2.sCount[nextLine] - state2.blkIndent > 3) isContinuation = true;
    if (state2.sCount[nextLine] < 0) isContinuation = true;
    if (!isContinuation) {
      const terminatorRules = state2.md.block.ruler.getRules("reference");
      const oldParentType = state2.parentType;
      state2.parentType = "reference";
      let terminate = false;
      for (let i = 0, l = terminatorRules.length; i < l; i++) if (terminatorRules[i](state2, nextLine, endLine, true)) {
        terminate = true;
        break;
      }
      state2.parentType = oldParentType;
      if (terminate) return -1;
    }
    return state2.bMarks[nextLine] + state2.tShift[nextLine];
  }
  function reference(state2, startLine, _endLine, silent) {
    const src = state2.src;
    let pos = state2.bMarks[startLine] + state2.tShift[startLine];
    let nextLine = startLine + 1;
    if (state2.sCount[startLine] - state2.blkIndent >= 4 && (silent || !state2.afterReference)) return false;
    if (src.charCodeAt(pos) !== 91) return false;
    let max = lineEnd(state2, startLine);
    let rawLabel = "";
    let labelEnd = -1;
    let segmentStart = ++pos;
    while (pos < max) {
      if (rawLabel.length + pos - segmentStart > MAX_LABEL_LENGTH * 2) return false;
      let ch = src.charCodeAt(pos);
      if (ch === 91) return false;
      if (ch === 93) {
        labelEnd = pos;
        break;
      }
      if (ch === 92) ch = src.charCodeAt(++pos);
      if (ch === 10 && pos < max) {
        const nextPos = getNextLinePos(state2, nextLine);
        if (nextPos < 0) return false;
        rawLabel += src.slice(segmentStart, max);
        pos = segmentStart = nextPos;
        max = lineEnd(state2, nextLine++);
        continue;
      }
      pos++;
    }
    if (labelEnd < 0 || src.charCodeAt(labelEnd + 1) !== 58) return false;
    rawLabel += src.slice(segmentStart, labelEnd);
    if (rawLabel.length > MAX_LABEL_LENGTH && countCodePoints(rawLabel) > MAX_LABEL_LENGTH) return false;
    pos = labelEnd + 2;
    while (pos < max) {
      const ch = src.charCodeAt(pos);
      if (ch === 10) {
        const nextPos = getNextLinePos(state2, nextLine);
        if (nextPos < 0) break;
        pos = nextPos;
        max = lineEnd(state2, nextLine++);
      } else if (isSpace(ch)) pos++;
      else break;
    }
    const destRes = state2.md.helpers.parseLinkDestination(src, pos, max);
    if (!destRes.ok) return false;
    const href = state2.md.normalizeLink(destRes.str);
    if (!state2.md.validateLink(href)) return false;
    pos = destRes.pos;
    const destEndPos = pos;
    const destEndMax = max;
    const destEndLineNo = nextLine;
    while (pos < max) {
      const ch = src.charCodeAt(pos);
      if (ch === 10) {
        const nextPos = getNextLinePos(state2, nextLine);
        if (nextPos < 0) break;
        pos = nextPos;
        max = lineEnd(state2, nextLine++);
      } else if (isSpace(ch)) pos++;
      else break;
    }
    const titleStart = pos;
    let titleRes = state2.md.helpers.parseLinkTitle(src, pos, max);
    while (titleRes.can_continue) {
      const nextPos = getNextLinePos(state2, nextLine);
      if (nextPos < 0) break;
      pos = nextPos;
      max = lineEnd(state2, nextLine++);
      titleRes = state2.md.helpers.parseLinkTitle(src, pos, max, titleRes);
    }
    let title;
    if (titleStart !== destEndPos && titleRes.ok) {
      title = titleRes.str;
      pos = titleRes.pos;
    } else {
      title = "";
      pos = destEndPos;
      max = destEndMax;
      nextLine = destEndLineNo;
    }
    while (pos < max) {
      if (!isSpace(src.charCodeAt(pos))) break;
      pos++;
    }
    if (pos < max && src.charCodeAt(pos) !== 10) {
      if (title) {
        title = "";
        pos = destEndPos;
        max = destEndMax;
        nextLine = destEndLineNo;
        while (pos < max) {
          if (!isSpace(src.charCodeAt(pos))) break;
          pos++;
        }
      }
    }
    if (pos < max && src.charCodeAt(pos) !== 10) return false;
    const label = normalizeReference(rawLabel);
    if (!label) return false;
    if (silent) return true;
    if (typeof state2.env.references === "undefined") state2.env.references = {};
    if (typeof state2.env.references[label] === "undefined") state2.env.references[label] = {
      title,
      href
    };
    const token = state2.push("reference_definition", "", 0);
    token.map = [startLine, nextLine];
    token.hidden = true;
    const meta = /* @__PURE__ */ Object.create(null);
    meta.label = label;
    token.meta = meta;
    state2.line = nextLine;
    return true;
  }
  var html_blocks_default = [
    "address",
    "article",
    "aside",
    "base",
    "basefont",
    "blockquote",
    "body",
    "caption",
    "center",
    "col",
    "colgroup",
    "dd",
    "details",
    "dialog",
    "dir",
    "div",
    "dl",
    "dt",
    "fieldset",
    "figcaption",
    "figure",
    "footer",
    "form",
    "frame",
    "frameset",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "head",
    "header",
    "hr",
    "html",
    "iframe",
    "legend",
    "li",
    "link",
    "main",
    "menu",
    "menuitem",
    "nav",
    "noframes",
    "ol",
    "optgroup",
    "option",
    "p",
    "param",
    "search",
    "section",
    "summary",
    "table",
    "tbody",
    "td",
    "tfoot",
    "th",
    "thead",
    "title",
    "tr",
    "track",
    "ul"
  ];
  var attr_name = "[a-zA-Z_:][a-zA-Z0-9:._-]*";
  var attr_value = `(?:[^"'=<>\`\\x00-\\x20]+|'[^']*'|"[^"]*")`;
  var ws = "[ \\t\\n\\r]";
  var open_tag = `<[A-Za-z][A-Za-z0-9\\-]*${`(?:${ws}+${attr_name}(?:${ws}*=${ws}*${attr_value})?)`}*${ws}*\\/?>`;
  var close_tag = `<\\/[A-Za-z][A-Za-z0-9\\-]*${ws}*>`;
  new RegExp(`^(?:${open_tag}|${close_tag}|<!---?>|<!--(?:[^-]|-[^-]|--[^>])*-->|<[?][\\s\\S]*?[?]>|<![A-Za-z][^>]*>|<!\\[CDATA\\[[\\s\\S]*?\\]\\]>)`);
  var HTML_OPEN_CLOSE_TAG_RE = new RegExp(`^(?:${open_tag}|${close_tag})`);
  var HTML_SEQUENCES = [
    [
      /^<(script|pre|style|textarea)(?=([ \t]|>|$))/i,
      /<\/(script|pre|style|textarea)>/i,
      true
    ],
    [
      /^<!--/,
      /-->/,
      true
    ],
    [
      /^<\?/,
      /\?>/,
      true
    ],
    [
      /^<![A-Za-z]/,
      />/,
      true
    ],
    [
      /^<!\[CDATA\[/,
      /\]\]>/,
      true
    ],
    [
      new RegExp(`^</?(${html_blocks_default.join("|")})(?=([ \\t]|/?>|$))`, "i"),
      /^$/,
      true
    ],
    [
      new RegExp(`${HTML_OPEN_CLOSE_TAG_RE.source}[ \\t]*$`),
      /^$/,
      false
    ]
  ];
  function html_block(state2, startLine, endLine, silent) {
    if (state2.afterReference && !silent) return false;
    let pos = state2.bMarks[startLine] + state2.tShift[startLine];
    let max = state2.eMarks[startLine];
    if (state2.sCount[startLine] - state2.blkIndent >= 4) return false;
    if (!state2.md.options.html) return false;
    if (state2.src.charCodeAt(pos) !== 60) return false;
    let lineText = state2.src.slice(pos, max);
    let i = 0;
    for (; i < HTML_SEQUENCES.length; i++) if (HTML_SEQUENCES[i][0].test(lineText)) break;
    if (i === HTML_SEQUENCES.length) return false;
    if (silent) return HTML_SEQUENCES[i][2];
    let nextLine = startLine + 1;
    const endsOnBlankLine = HTML_SEQUENCES[i][1].test("");
    if (!HTML_SEQUENCES[i][1].test(lineText)) for (; nextLine < endLine; nextLine++) {
      if (state2.sCount[nextLine] < state2.blkIndent) {
        if (endsOnBlankLine || !state2.isEmpty(nextLine)) break;
      }
      pos = state2.bMarks[nextLine] + state2.tShift[nextLine];
      max = state2.eMarks[nextLine];
      lineText = state2.src.slice(pos, max);
      if (HTML_SEQUENCES[i][1].test(lineText)) {
        if (lineText.length !== 0) nextLine++;
        break;
      }
    }
    state2.line = nextLine;
    const token = state2.push("html_block", "", 0);
    token.map = [startLine, nextLine];
    token.content = state2.getLines(startLine, nextLine, state2.blkIndent, true);
    return true;
  }
  function heading(state2, startLine, endLine, silent) {
    if (state2.afterReference && !silent) return false;
    let pos = state2.bMarks[startLine] + state2.tShift[startLine];
    let max = state2.eMarks[startLine];
    if (state2.sCount[startLine] - state2.blkIndent >= 4) return false;
    let ch = state2.src.charCodeAt(pos);
    if (ch !== 35 || pos >= max) return false;
    let level = 1;
    ch = state2.src.charCodeAt(++pos);
    while (ch === 35 && pos < max && level <= 6) {
      level++;
      ch = state2.src.charCodeAt(++pos);
    }
    if (level > 6 || pos < max && !isSpace(ch)) return false;
    if (silent) return true;
    max = state2.skipSpacesBack(max, pos);
    const tmp = state2.skipCharsBack(max, 35, pos);
    if (tmp > pos && isSpace(state2.src.charCodeAt(tmp - 1))) max = tmp;
    state2.line = startLine + 1;
    const token_o = state2.push("heading_open", `h${level}`, 1);
    token_o.markup = "########".slice(0, level);
    token_o.map = [startLine, state2.line];
    const token_i = state2.push("inline", "", 0);
    token_i.content = asciiTrim(state2.src.slice(pos, max));
    token_i.map = [startLine, state2.line];
    token_i.children = [];
    const token_c = state2.push("heading_close", `h${level}`, -1);
    token_c.markup = "########".slice(0, level);
    return true;
  }
  function getSetextMarkerCode(state2, line) {
    if (state2.sCount[line] < state2.blkIndent) return 0;
    const pos = state2.bMarks[line] + state2.tShift[line];
    const marker = state2.src.charCodeAt(pos);
    if (marker !== 45 && marker !== 61) return 0;
    return state2.skipSpaces(state2.skipChars(pos, marker)) >= state2.eMarks[line] ? marker : 0;
  }
  function lheading(state2, startLine, endLine, silent) {
    if (silent) return getSetextMarkerCode(state2, startLine) !== 0;
    if (state2.sCount[startLine] - state2.blkIndent >= 4 && !state2.afterReference) return false;
    const terminatorRules = state2.md.block.ruler.getRules("paragraph");
    const oldParentType = state2.parentType;
    state2.parentType = "paragraph";
    let marker = 0;
    let nextLine = startLine + 1;
    for (; nextLine < endLine && !state2.isEmpty(nextLine); nextLine++) {
      if (state2.sCount[nextLine] - state2.blkIndent > 3) continue;
      marker = getSetextMarkerCode(state2, nextLine);
      if (marker) break;
      if (state2.sCount[nextLine] < 0) continue;
      let terminate = false;
      for (let i = 0, l = terminatorRules.length; i < l; i++) if (terminatorRules[i](state2, nextLine, endLine, true)) {
        terminate = true;
        break;
      }
      if (terminate) break;
    }
    if (!marker) {
      state2.parentType = oldParentType;
      return false;
    }
    const level = marker === 61 ? 1 : 2;
    const content = asciiTrim(state2.getLines(startLine, nextLine, state2.blkIndent, false));
    state2.line = nextLine + 1;
    const token_o = state2.push("heading_open", `h${level}`, 1);
    token_o.markup = String.fromCharCode(marker);
    token_o.map = [startLine, state2.line];
    const token_i = state2.push("inline", "", 0);
    token_i.content = content;
    token_i.map = [startLine, state2.line - 1];
    token_i.children = [];
    const token_c = state2.push("heading_close", `h${level}`, -1);
    token_c.markup = token_o.markup;
    state2.parentType = oldParentType;
    return true;
  }
  function paragraph(state2, startLine, endLine) {
    const terminatorRules = state2.md.block.ruler.getRules("paragraph");
    const oldParentType = state2.parentType;
    let nextLine = startLine + 1;
    state2.parentType = "paragraph";
    for (; nextLine < endLine && !state2.isEmpty(nextLine); nextLine++) {
      if (state2.sCount[nextLine] - state2.blkIndent > 3) continue;
      if (state2.sCount[nextLine] < 0) continue;
      let terminate = false;
      for (let i = 0, l = terminatorRules.length; i < l; i++) if (terminatorRules[i](state2, nextLine, endLine, true)) {
        terminate = true;
        break;
      }
      if (terminate) break;
    }
    const content = asciiTrim(state2.getLines(startLine, nextLine, state2.blkIndent, false));
    state2.line = nextLine;
    const token_o = state2.push("paragraph_open", "p", 1);
    token_o.map = [startLine, state2.line];
    const token_i = state2.push("inline", "", 0);
    token_i.content = content;
    token_i.map = [startLine, state2.line];
    token_i.children = [];
    state2.push("paragraph_close", "p", -1);
    state2.parentType = oldParentType;
    return true;
  }
  var _rules$1 = [
    [
      "table",
      table,
      ["paragraph", "reference"]
    ],
    ["code", code],
    [
      "fence",
      fence,
      [
        "paragraph",
        "reference",
        "blockquote",
        "list"
      ]
    ],
    [
      "blockquote",
      blockquote,
      [
        "paragraph",
        "reference",
        "blockquote",
        "list"
      ]
    ],
    [
      "hr",
      hr,
      [
        "paragraph",
        "reference",
        "blockquote",
        "list"
      ]
    ],
    [
      "list",
      list,
      [
        "paragraph",
        "reference",
        "blockquote"
      ]
    ],
    ["reference", reference],
    [
      "html_block",
      html_block,
      [
        "paragraph",
        "reference",
        "blockquote"
      ]
    ],
    [
      "heading",
      heading,
      [
        "paragraph",
        "reference",
        "blockquote"
      ]
    ],
    [
      "lheading",
      lheading,
      ["reference"]
    ],
    ["paragraph", paragraph]
  ];
  var ParserBlock = class {
    constructor() {
      _defineProperty(
        this,
        /**
        * {@link Ruler} instance. Keep configuration of block rules.
        */
        "ruler",
        new Ruler()
      );
      _defineProperty(this, "State", StateBlock);
      for (let i = 0; i < _rules$1.length; i++) this.ruler.push(_rules$1[i][0], _rules$1[i][1], { alt: (_rules$1[i][2] || []).slice() });
    }
    tokenize(state2, startLine, endLine) {
      const rules = this.ruler.getRules("");
      const len = rules.length;
      const maxNesting = state2.md.options.maxNesting;
      const oldAfterReference = state2.afterReference;
      state2.afterReference = false;
      let line = startLine;
      let hasEmptyLines = false;
      while (line < endLine) {
        state2.line = line = state2.skipEmptyLines(line);
        if (line >= endLine) break;
        if (state2.afterReference && state2.sCount[line] >= 0 && state2.sCount[line] - state2.blkIndent < 4) {
          const terminatorRules = this.ruler.getRules("paragraph");
          const oldParentType = state2.parentType;
          state2.parentType = "paragraph";
          for (let i = 0; i < terminatorRules.length; i++) if (terminatorRules[i](state2, line, endLine, true)) {
            state2.afterReference = false;
            break;
          }
          state2.parentType = oldParentType;
        }
        if (state2.sCount[line] < state2.blkIndent && !state2.afterReference) break;
        if (state2.level >= maxNesting) {
          state2.line = endLine;
          break;
        }
        const prevLine = state2.line;
        let ok = false;
        for (let i = 0; i < len; i++) {
          ok = rules[i](state2, line, endLine, false);
          if (ok) {
            if (prevLine >= state2.line) throw new Error("block rule didn't increment state.line");
            state2.afterReference = rules[i] === reference && state2.line < endLine && !state2.isEmpty(state2.line);
            break;
          }
        }
        if (!ok) throw new Error("none of the block rules matched");
        state2.tight = !hasEmptyLines;
        if (state2.isEmpty(state2.line - 1)) hasEmptyLines = true;
        line = state2.line;
        if (line < endLine && state2.isEmpty(line)) {
          hasEmptyLines = true;
          line++;
          state2.line = line;
        }
      }
      state2.afterReference = oldAfterReference;
    }
    /**
    * Process input string and push block tokens into `outTokens`
    */
    parse(src, md, env, outTokens) {
      if (!src) return;
      const state2 = new this.State(src, md, env, outTokens);
      this.tokenize(state2, state2.line, state2.lineMax);
    }
  };
  var StateInline = class {
    constructor(src, md, env, outTokens) {
      _defineProperty(this, "pos", 0);
      _defineProperty(this, "level", 0);
      _defineProperty(this, "pending", "");
      _defineProperty(this, "pendingLevel", 0);
      _defineProperty(this, "cache", {});
      _defineProperty(this, "linkLabelEnds", void 0);
      _defineProperty(this, "imageLabelEnds", void 0);
      _defineProperty(this, "backticks", {});
      _defineProperty(this, "backticksScanned", false);
      _defineProperty(this, "linkLevel", 0);
      _defineProperty(this, "delimiters", []);
      _defineProperty(this, "_prev_delimiters", []);
      _defineProperty(this, "Token", Token);
      this.src = src;
      this.env = env;
      this.md = md;
      this.tokens = outTokens;
      this.tokens_meta = Array(outTokens.length);
      this.posMax = src.length;
      this.htmlCommentEnd = src.length;
      this.htmlCdataEnd = src.length;
      this.htmlPiEnd = src.length;
      this.htmlDeclarationEnd = src.length;
    }
    pushPending() {
      const token = new Token("text", "", 0);
      token.content = this.pending;
      token.level = this.pendingLevel;
      this.tokens.push(token);
      this.pending = "";
      return token;
    }
    push(type, tag, nesting) {
      if (this.pending) this.pushPending();
      const token = new Token(type, tag, nesting);
      let token_meta = void 0;
      if (nesting < 0) {
        this.level--;
        this.delimiters = this._prev_delimiters.pop();
      }
      token.level = this.level;
      if (nesting > 0) {
        this.level++;
        this._prev_delimiters.push(this.delimiters);
        this.delimiters = [];
        token_meta = { delimiters: this.delimiters };
      }
      this.pendingLevel = this.level;
      this.tokens.push(token);
      this.tokens_meta.push(token_meta);
      return token;
    }
    scanDelims(start, canSplitWord) {
      const max = this.posMax;
      const marker = this.src.charCodeAt(start);
      let lastChar;
      if (start === 0) lastChar = 32;
      else if (start === 1) {
        lastChar = this.src.charCodeAt(0);
        if ((lastChar & 63488) === 55296) lastChar = 65533;
      } else {
        lastChar = this.src.charCodeAt(start - 1);
        if ((lastChar & 64512) === 56320) {
          const highSurr = this.src.charCodeAt(start - 2);
          lastChar = (highSurr & 64512) === 55296 ? 65536 + (highSurr - 55296 << 10) + (lastChar - 56320) : 65533;
        } else if ((lastChar & 64512) === 55296) lastChar = 65533;
      }
      let pos = start;
      while (pos < max && this.src.charCodeAt(pos) === marker) pos++;
      const count = pos - start;
      let nextChar = pos < max ? this.src.charCodeAt(pos) : 32;
      if ((nextChar & 64512) === 55296) {
        const lowSurr = this.src.charCodeAt(pos + 1);
        nextChar = (lowSurr & 64512) === 56320 ? 65536 + (nextChar - 55296 << 10) + (lowSurr - 56320) : 65533;
      } else if ((nextChar & 64512) === 56320) nextChar = 65533;
      const isLastPunctChar = isPunctCharCode(lastChar);
      const isNextPunctChar = isPunctCharCode(nextChar);
      const isLastWhiteSpace = isWhiteSpace(lastChar);
      const isNextWhiteSpace = isWhiteSpace(nextChar);
      const left_flanking = !isNextWhiteSpace && (!isNextPunctChar || isLastWhiteSpace || isLastPunctChar);
      const right_flanking = !isLastWhiteSpace && (!isLastPunctChar || isNextWhiteSpace || isNextPunctChar);
      return {
        can_open: left_flanking && (canSplitWord || !right_flanking || isLastPunctChar),
        can_close: right_flanking && (canSplitWord || !left_flanking || isNextPunctChar),
        length: count
      };
    }
  };
  function isTerminatorChar(ch) {
    switch (ch) {
      case 10:
      case 33:
      case 35:
      case 36:
      case 37:
      case 38:
      case 42:
      case 43:
      case 45:
      case 58:
      case 60:
      case 61:
      case 62:
      case 64:
      case 91:
      case 92:
      case 93:
      case 94:
      case 95:
      case 96:
      case 123:
      case 125:
      case 126:
        return true;
      default:
        return false;
    }
  }
  function text(state2, silent) {
    let pos = state2.pos;
    while (pos < state2.posMax && !isTerminatorChar(state2.src.charCodeAt(pos))) pos++;
    if (pos === state2.pos) return false;
    if (!silent) state2.pending += state2.src.slice(state2.pos, pos);
    state2.pos = pos;
    return true;
  }
  function isAsciiAlpha(code2) {
    return code2 >= 65 && code2 <= 90 || code2 >= 97 && code2 <= 122;
  }
  function isSchemeChar(code2) {
    return code2 >= 65 && code2 <= 90 || code2 >= 97 && code2 <= 122 || code2 >= 48 && code2 <= 57 || code2 === 43 || code2 === 45 || code2 === 46;
  }
  function linkify(state2, silent) {
    if (silent) return false;
    if (!state2.md.options.linkify) return false;
    if (state2.linkLevel > 0) return false;
    const pos = state2.pos;
    const max = state2.posMax;
    if (pos + 3 > max) return false;
    if (state2.src.charCodeAt(pos) !== 58) return false;
    if (state2.src.charCodeAt(pos + 1) !== 47) return false;
    if (state2.src.charCodeAt(pos + 2) !== 47) return false;
    const protoMin = pos - Math.min(10, state2.pending.length, pos);
    let protoStart = pos;
    while (protoStart > protoMin && isSchemeChar(state2.src.charCodeAt(protoStart - 1))) protoStart--;
    if (protoStart === pos || !isAsciiAlpha(state2.src.charCodeAt(protoStart))) return false;
    const protoLength = pos - protoStart;
    const link2 = state2.md.linkify.matchAtStart(state2.src.slice(protoStart, max));
    if (!link2) return false;
    let url = link2.url;
    if (url.length <= protoLength) return false;
    let urlEnd = url.length;
    while (urlEnd > 0 && url.charCodeAt(urlEnd - 1) === 42) urlEnd--;
    if (urlEnd !== url.length) url = url.slice(0, urlEnd);
    const fullUrl = state2.md.normalizeLink(url);
    if (!state2.md.validateLink(fullUrl)) return false;
    state2.pending = state2.pending.slice(0, -protoLength);
    const token_o = state2.push("link_open", "a", 1);
    token_o.attrs = [["href", fullUrl]];
    token_o.markup = "linkify";
    token_o.info = "auto";
    const token_t = state2.push("text", "", 0);
    token_t.content = state2.md.normalizeLinkText(url);
    const token_c = state2.push("link_close", "a", -1);
    token_c.markup = "linkify";
    token_c.info = "auto";
    state2.pos += url.length - protoLength;
    return true;
  }
  function newline(state2, silent) {
    let pos = state2.pos;
    if (state2.src.charCodeAt(pos) !== 10) return false;
    const pmax = state2.pending.length - 1;
    const max = state2.posMax;
    if (!silent) {
      if (pmax >= 0 && state2.pending.charCodeAt(pmax) === 32) {
        if (pmax >= 1 && state2.pending.charCodeAt(pmax - 1) === 32) {
          let ws2 = pmax - 1;
          while (ws2 >= 1 && state2.pending.charCodeAt(ws2 - 1) === 32) ws2--;
          state2.pending = state2.pending.slice(0, ws2);
          state2.push("hardbreak", "br", 0);
        } else {
          state2.pending = state2.pending.slice(0, -1);
          state2.push("softbreak", "br", 0);
        }
      } else state2.push("softbreak", "br", 0);
    }
    pos++;
    while (pos < max && isSpace(state2.src.charCodeAt(pos))) pos++;
    state2.pos = pos;
    return true;
  }
  var ESCAPED = [];
  for (let i = 0; i < 256; i++) ESCAPED.push(0);
  "\\!\"#$%&'()*+,./:;<=>?@[]^_`{|}~-".split("").forEach(function(ch) {
    ESCAPED[ch.charCodeAt(0)] = 1;
  });
  function escape(state2, silent) {
    let pos = state2.pos;
    const max = state2.posMax;
    if (state2.src.charCodeAt(pos) !== 92) return false;
    pos++;
    if (pos >= max) return false;
    let ch1 = state2.src.charCodeAt(pos);
    if (ch1 === 10) {
      if (!silent) state2.push("hardbreak", "br", 0);
      pos++;
      while (pos < max) {
        ch1 = state2.src.charCodeAt(pos);
        if (!isSpace(ch1)) break;
        pos++;
      }
      state2.pos = pos;
      return true;
    }
    if (ch1 === 32) {
      if (!silent) {
        const token = state2.push("text_special", "", 0);
        token.content = "\\";
        token.markup = "\\";
        token.info = "escape";
      }
      state2.pos = pos;
      return true;
    }
    let escapedStr = state2.src[pos];
    if (ch1 >= 55296 && ch1 <= 56319 && pos + 1 < max) {
      const ch2 = state2.src.charCodeAt(pos + 1);
      if (ch2 >= 56320 && ch2 <= 57343) {
        escapedStr += state2.src[pos + 1];
        pos++;
      }
    }
    const origStr = "\\" + escapedStr;
    if (!silent) {
      const token = state2.push("text_special", "", 0);
      if (ch1 < 256 && ESCAPED[ch1] !== 0) token.content = escapedStr;
      else token.content = origStr;
      token.markup = origStr;
      token.info = "escape";
    }
    state2.pos = pos + 1;
    return true;
  }
  function buildLastRuns(src) {
    const lastRuns = {};
    let pos = 0;
    while ((pos = src.indexOf("`", pos)) !== -1) {
      const start = pos;
      while (src.charCodeAt(++pos) === 96) ;
      lastRuns[pos - start] = start;
    }
    return lastRuns;
  }
  function backtick(state2, silent) {
    var _state$backticks$open;
    const start = state2.pos;
    if (state2.src.charCodeAt(start) !== 96) return false;
    const max = state2.posMax;
    let pos = start + 1;
    while (pos < max && state2.src.charCodeAt(pos) === 96) pos++;
    const marker = state2.src.slice(start, pos);
    const openerLength = marker.length;
    if (!state2.backticksScanned) {
      state2.backticks = buildLastRuns(state2.src);
      state2.backticksScanned = true;
    }
    if (((_state$backticks$open = state2.backticks[openerLength]) !== null && _state$backticks$open !== void 0 ? _state$backticks$open : -1) >= pos) {
      let matchEnd = pos;
      let matchStart;
      while ((matchStart = state2.src.indexOf("`", matchEnd)) !== -1 && matchStart < max) {
        matchEnd = matchStart + 1;
        while (state2.src.charCodeAt(matchEnd) === 96) matchEnd++;
        if (matchEnd > max) break;
        if (matchEnd - matchStart === openerLength) {
          if (!silent) {
            const token = state2.push("code_inline", "code", 0);
            token.markup = marker;
            let content = state2.src.slice(pos, matchStart).replace(/\n/g, " ");
            if (content.startsWith(" ") && content.endsWith(" ") && /[^ ]/.test(content)) content = content.slice(1, -1);
            token.content = content;
          }
          state2.pos = matchEnd;
          return true;
        }
      }
    }
    if (!silent) state2.pending += marker;
    state2.pos = pos;
    return true;
  }
  function strikethrough_tokenize(state2, silent) {
    const start = state2.pos;
    const marker = state2.src.charCodeAt(start);
    if (silent) return false;
    if (marker !== 126) return false;
    const scanned = state2.scanDelims(state2.pos, true);
    let len = scanned.length;
    const ch = String.fromCharCode(marker);
    if (len < 2) return false;
    let token;
    if (len % 2) {
      token = state2.push("text", "", 0);
      token.content = ch;
      len--;
    }
    for (let i = 0; i < len; i += 2) {
      token = state2.push("text", "", 0);
      token.content = ch + ch;
      state2.delimiters.push({
        marker,
        length: 0,
        token: state2.tokens.length - 1,
        end: -1,
        open: scanned.can_open,
        close: scanned.can_close
      });
    }
    state2.pos += scanned.length;
    return true;
  }
  function postProcess$1(state2, delimiters) {
    let token;
    const loneMarkers = [];
    const max = delimiters.length;
    for (let i = 0; i < max; i++) {
      const startDelim = delimiters[i];
      if (startDelim.marker !== 126) continue;
      if (startDelim.end === -1) continue;
      const endDelim = delimiters[startDelim.end];
      token = state2.tokens[startDelim.token];
      token.type = "s_open";
      token.tag = "s";
      token.nesting = 1;
      token.markup = "~~";
      token.content = "";
      token = state2.tokens[endDelim.token];
      token.type = "s_close";
      token.tag = "s";
      token.nesting = -1;
      token.markup = "~~";
      token.content = "";
      if (state2.tokens[endDelim.token - 1].type === "text" && state2.tokens[endDelim.token - 1].content === "~") loneMarkers.push(endDelim.token - 1);
    }
    while (loneMarkers.length) {
      const i = loneMarkers.pop();
      let j = i + 1;
      while (j < state2.tokens.length && state2.tokens[j].type === "s_close") j++;
      j--;
      if (i !== j) {
        token = state2.tokens[j];
        state2.tokens[j] = state2.tokens[i];
        state2.tokens[i] = token;
      }
    }
  }
  function strikethrough_postProcess(state2) {
    const tokens_meta = state2.tokens_meta;
    const max = state2.tokens_meta.length;
    postProcess$1(state2, state2.delimiters);
    for (let curr = 0; curr < max; curr++) {
      var _tokens_meta$curr;
      const delimiters = (_tokens_meta$curr = tokens_meta[curr]) === null || _tokens_meta$curr === void 0 ? void 0 : _tokens_meta$curr.delimiters;
      if (delimiters) postProcess$1(state2, delimiters);
    }
  }
  var strikethrough_default = {
    tokenize: strikethrough_tokenize,
    postProcess: strikethrough_postProcess
  };
  function emphasis_tokenize(state2, silent) {
    const start = state2.pos;
    const marker = state2.src.charCodeAt(start);
    if (silent) return false;
    if (marker !== 95 && marker !== 42) return false;
    const scanned = state2.scanDelims(state2.pos, marker === 42);
    for (let i = 0; i < scanned.length; i++) {
      const token = state2.push("text", "", 0);
      token.content = String.fromCharCode(marker);
      state2.delimiters.push({
        marker,
        length: scanned.length,
        token: state2.tokens.length - 1,
        end: -1,
        open: scanned.can_open,
        close: scanned.can_close
      });
    }
    state2.pos += scanned.length;
    return true;
  }
  function postProcess(state2, delimiters) {
    const max = delimiters.length;
    for (let i = max - 1; i >= 0; i--) {
      const startDelim = delimiters[i];
      if (startDelim.marker !== 95 && startDelim.marker !== 42) continue;
      if (startDelim.end === -1) continue;
      const endDelim = delimiters[startDelim.end];
      const isStrong = i > 0 && delimiters[i - 1].end === startDelim.end + 1 && delimiters[i - 1].marker === startDelim.marker && delimiters[i - 1].token === startDelim.token - 1 && delimiters[startDelim.end + 1].token === endDelim.token + 1;
      const ch = String.fromCharCode(startDelim.marker);
      const token_o = state2.tokens[startDelim.token];
      token_o.type = isStrong ? "strong_open" : "em_open";
      token_o.tag = isStrong ? "strong" : "em";
      token_o.nesting = 1;
      token_o.markup = isStrong ? ch + ch : ch;
      token_o.content = "";
      const token_c = state2.tokens[endDelim.token];
      token_c.type = isStrong ? "strong_close" : "em_close";
      token_c.tag = isStrong ? "strong" : "em";
      token_c.nesting = -1;
      token_c.markup = isStrong ? ch + ch : ch;
      token_c.content = "";
      if (isStrong) {
        state2.tokens[delimiters[i - 1].token].content = "";
        state2.tokens[delimiters[startDelim.end + 1].token].content = "";
        i--;
      }
    }
  }
  function emphasis_post_process(state2) {
    const tokens_meta = state2.tokens_meta;
    const max = state2.tokens_meta.length;
    postProcess(state2, state2.delimiters);
    for (let curr = 0; curr < max; curr++) {
      var _tokens_meta$curr;
      const delimiters = (_tokens_meta$curr = tokens_meta[curr]) === null || _tokens_meta$curr === void 0 ? void 0 : _tokens_meta$curr.delimiters;
      if (delimiters) postProcess(state2, delimiters);
    }
  }
  var emphasis_default = {
    tokenize: emphasis_tokenize,
    postProcess: emphasis_post_process
  };
  function link(state2, silent) {
    let code2, label, res, ref;
    let href = "";
    let title = "";
    let start = state2.pos;
    let parseReference = true;
    if (state2.src.charCodeAt(state2.pos) !== 91) return false;
    const oldPos = state2.pos;
    const max = state2.posMax;
    const labelStart = state2.pos + 1;
    const labelEnd = state2.md.helpers.parseLinkLabel(state2, state2.pos, true);
    if (labelEnd < 0) return false;
    let pos = labelEnd + 1;
    if (pos < max && state2.src.charCodeAt(pos) === 40) {
      pos++;
      for (; pos < max; pos++) {
        code2 = state2.src.charCodeAt(pos);
        if (!isSpace(code2) && code2 !== 10) break;
      }
      start = pos;
      res = state2.md.helpers.parseLinkDestination(state2.src, pos, state2.posMax);
      if (res.ok) {
        href = state2.md.normalizeLink(res.str);
        if (state2.md.validateLink(href)) pos = res.pos;
        else href = "";
        start = pos;
        for (; pos < max; pos++) {
          code2 = state2.src.charCodeAt(pos);
          if (!isSpace(code2) && code2 !== 10) break;
        }
        res = state2.md.helpers.parseLinkTitle(state2.src, pos, state2.posMax);
        if (pos < max && start !== pos && res.ok) {
          title = res.str;
          pos = res.pos;
          for (; pos < max; pos++) {
            code2 = state2.src.charCodeAt(pos);
            if (!isSpace(code2) && code2 !== 10) break;
          }
        }
      }
      if (pos < max && state2.src.charCodeAt(pos) === 41) {
        pos++;
        parseReference = false;
      } else pos = labelEnd + 1;
    }
    if (parseReference) {
      if (typeof state2.env.references === "undefined") return false;
      if (pos < max && state2.src.charCodeAt(pos) === 91) {
        let end = pos + 1;
        let escaped = false;
        for (let length = 0; end < max && length <= 999; length++) {
          code2 = state2.src.charCodeAt(end);
          if (!escaped && code2 === 91) break;
          if (!escaped && code2 === 93) {
            label = state2.src.slice(pos + 1, end);
            pos = end + 1;
            break;
          }
          escaped = !escaped && code2 === 92;
          end++;
          if (code2 >= 55296 && code2 <= 56319 && end < max) {
            const low = state2.src.charCodeAt(end);
            if (low >= 56320 && low <= 57343) end++;
          }
        }
      }
      if (!label) {
        if (labelEnd - labelStart > 1998) return false;
        if (labelEnd - labelStart > 999) {
          let length = 0;
          for (let i = labelStart; i < labelEnd; i++) {
            if (++length > 999) return false;
            if (state2.src.codePointAt(i) > 65535) i++;
          }
        }
        label = state2.src.slice(labelStart, labelEnd);
      }
      label = normalizeReference(label);
      ref = state2.env.references[label];
      if (!ref) {
        state2.pos = oldPos;
        return false;
      }
      href = ref.href;
      title = ref.title;
      if (state2.env.referenceBudget !== void 0) {
        var _title$length;
        const cost = href.length + ((_title$length = title === null || title === void 0 ? void 0 : title.length) !== null && _title$length !== void 0 ? _title$length : 0);
        if (cost > state2.env.referenceBudget) {
          state2.pos = oldPos;
          return false;
        }
        if (!silent) state2.env.referenceBudget -= cost;
      }
    }
    if (!silent) {
      state2.pos = labelStart;
      state2.posMax = labelEnd;
      const token_o = state2.push("link_open", "a", 1);
      const attrs = [["href", href]];
      token_o.attrs = attrs;
      if (title) attrs.push(["title", title]);
      if (label) {
        const meta = /* @__PURE__ */ Object.create(null);
        meta.label = label;
        token_o.meta = meta;
      }
      state2.linkLevel++;
      state2.md.inline.tokenize(state2);
      state2.linkLevel--;
      state2.push("link_close", "a", -1);
    }
    state2.pos = pos;
    state2.posMax = max;
    return true;
  }
  function image(state2, silent) {
    let code2, label, res, ref;
    let href = "";
    let title = "";
    let start = state2.pos;
    let parseReference = true;
    if (state2.src.charCodeAt(state2.pos) !== 33) return false;
    if (state2.src.charCodeAt(state2.pos + 1) !== 91) return false;
    const oldPos = state2.pos;
    const max = state2.posMax;
    const labelStart = state2.pos + 2;
    const labelEnd = state2.md.helpers.parseLinkLabel(state2, state2.pos + 1, false);
    if (labelEnd < 0) return false;
    let pos = labelEnd + 1;
    if (pos < max && state2.src.charCodeAt(pos) === 40) {
      pos++;
      for (; pos < max; pos++) {
        code2 = state2.src.charCodeAt(pos);
        if (!isSpace(code2) && code2 !== 10) break;
      }
      start = pos;
      res = state2.md.helpers.parseLinkDestination(state2.src, pos, state2.posMax);
      if (res.ok) {
        href = state2.md.normalizeLink(res.str);
        if (state2.md.validateLink(href)) pos = res.pos;
        else href = "";
        start = pos;
        for (; pos < max; pos++) {
          code2 = state2.src.charCodeAt(pos);
          if (!isSpace(code2) && code2 !== 10) break;
        }
        res = state2.md.helpers.parseLinkTitle(state2.src, pos, state2.posMax);
        if (pos < max && start !== pos && res.ok) {
          title = res.str;
          pos = res.pos;
          for (; pos < max; pos++) {
            code2 = state2.src.charCodeAt(pos);
            if (!isSpace(code2) && code2 !== 10) break;
          }
        }
      }
      if (pos < max && state2.src.charCodeAt(pos) === 41) {
        pos++;
        parseReference = false;
      } else pos = labelEnd + 1;
    }
    if (parseReference) {
      if (typeof state2.env.references === "undefined") return false;
      if (pos < max && state2.src.charCodeAt(pos) === 91) {
        let end = pos + 1;
        let escaped = false;
        for (let length = 0; end < max && length <= 999; length++) {
          code2 = state2.src.charCodeAt(end);
          if (!escaped && code2 === 91) break;
          if (!escaped && code2 === 93) {
            label = state2.src.slice(pos + 1, end);
            pos = end + 1;
            break;
          }
          escaped = !escaped && code2 === 92;
          end++;
          if (code2 >= 55296 && code2 <= 56319 && end < max) {
            const low = state2.src.charCodeAt(end);
            if (low >= 56320 && low <= 57343) end++;
          }
        }
      }
      if (!label) {
        if (labelEnd - labelStart > 1998) return false;
        if (labelEnd - labelStart > 999) {
          let length = 0;
          for (let i = labelStart; i < labelEnd; i++) {
            if (++length > 999) return false;
            if (state2.src.codePointAt(i) > 65535) i++;
          }
        }
        label = state2.src.slice(labelStart, labelEnd);
      }
      label = normalizeReference(label);
      ref = state2.env.references[label];
      if (!ref) {
        state2.pos = oldPos;
        return false;
      }
      href = ref.href;
      title = ref.title;
      if (state2.env.referenceBudget !== void 0) {
        var _title$length;
        const cost = href.length + ((_title$length = title === null || title === void 0 ? void 0 : title.length) !== null && _title$length !== void 0 ? _title$length : 0);
        if (cost > state2.env.referenceBudget) {
          state2.pos = oldPos;
          return false;
        }
        if (!silent) state2.env.referenceBudget -= cost;
      }
    }
    if (!silent) {
      const token = state2.push("image", "img", 0);
      const attrs = [["src", href], ["alt", ""]];
      token.attrs = attrs;
      token.children = [];
      token.content = state2.src.slice(labelStart, labelEnd);
      if (labelStart < labelEnd) {
        const { tokens, tokens_meta, delimiters, _prev_delimiters, level, linkLevel } = state2;
        state2.pos = labelStart;
        state2.posMax = labelEnd;
        state2.tokens = token.children;
        state2.tokens_meta = [];
        state2.delimiters = [];
        state2._prev_delimiters = [];
        state2.level = state2.pendingLevel = 0;
        state2.linkLevel = 0;
        state2.md.inline.tokenize(state2);
        for (const rule of state2.md.inline.ruler2.getRules("")) rule(state2);
        state2.tokens = tokens;
        state2.tokens_meta = tokens_meta;
        state2.delimiters = delimiters;
        state2._prev_delimiters = _prev_delimiters;
        state2.level = state2.pendingLevel = level;
        state2.linkLevel = linkLevel;
      }
      if (title) attrs.push(["title", title]);
      if (label) {
        const meta = /* @__PURE__ */ Object.create(null);
        meta.label = label;
        token.meta = meta;
      }
    }
    state2.pos = pos;
    state2.posMax = max;
    return true;
  }
  var EMAIL_RE = /^([a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*)$/;
  var AUTOLINK_RE = /^([a-zA-Z][a-zA-Z0-9+.-]{1,31}):([^<>\x00-\x20]*)$/;
  function autolink(state2, silent) {
    let pos = state2.pos;
    if (state2.src.charCodeAt(pos) !== 60) return false;
    const start = state2.pos;
    const max = state2.posMax;
    for (; ; ) {
      if (++pos >= max) return false;
      const ch = state2.src.charCodeAt(pos);
      if (ch === 60) return false;
      if (ch === 62) break;
    }
    const url = state2.src.slice(start + 1, pos);
    if (AUTOLINK_RE.test(url)) {
      const fullUrl = state2.md.normalizeLink(url);
      if (!state2.md.validateLink(fullUrl)) return false;
      if (!silent) {
        const token_o = state2.push("link_open", "a", 1);
        token_o.attrs = [["href", fullUrl]];
        token_o.markup = "autolink";
        token_o.info = "auto";
        const token_t = state2.push("text", "", 0);
        token_t.content = state2.md.normalizeLinkText(url);
        const token_c = state2.push("link_close", "a", -1);
        token_c.markup = "autolink";
        token_c.info = "auto";
      }
      state2.pos += url.length + 2;
      return true;
    }
    if (EMAIL_RE.test(url)) {
      const fullUrl = state2.md.normalizeLink(`mailto:${url}`);
      if (!state2.md.validateLink(fullUrl)) return false;
      if (!silent) {
        const token_o = state2.push("link_open", "a", 1);
        token_o.attrs = [["href", fullUrl]];
        token_o.markup = "autolink";
        token_o.info = "auto";
        const token_t = state2.push("text", "", 0);
        token_t.content = state2.md.normalizeLinkText(url);
        const token_c = state2.push("link_close", "a", -1);
        token_c.markup = "autolink";
        token_c.info = "auto";
      }
      state2.pos += url.length + 2;
      return true;
    }
    return false;
  }
  function isLinkOpen(str) {
    return /^<a[>\s]/i.test(str);
  }
  function isLinkClose(str) {
    return /^<\/a\s*>/i.test(str);
  }
  function isLetter(ch) {
    const lc = ch | 32;
    return lc >= 97 && lc <= 122;
  }
  function scanSpecial(state2, pos) {
    const src = state2.src;
    if (src.startsWith("<!--", pos)) {
      const start = pos + 4;
      if (src.startsWith(">", start)) return start + 1;
      if (src.startsWith("->", start)) return start + 2;
      if (start > state2.htmlCommentEnd) return -1;
      const end = src.indexOf("-->", start);
      if (end >= 0) return end + 3;
      state2.htmlCommentEnd = src.lastIndexOf("-->", start - 1);
    } else if (src.startsWith("<![CDATA[", pos)) {
      const start = pos + 9;
      if (start > state2.htmlCdataEnd) return -1;
      const end = src.indexOf("]]>", start);
      if (end >= 0) return end + 3;
      state2.htmlCdataEnd = src.lastIndexOf("]]>", start - 1);
    } else if (src.charCodeAt(pos + 1) === 63) {
      const start = pos + 2;
      if (start > state2.htmlPiEnd) return -1;
      const end = src.indexOf("?>", start);
      if (end >= 0) return end + 2;
      state2.htmlPiEnd = src.lastIndexOf("?>", start - 1);
    } else if (isLetter(src.charCodeAt(pos + 2))) {
      const start = pos + 3;
      if (start > state2.htmlDeclarationEnd) return -1;
      const end = src.indexOf(">", start);
      if (end >= 0) return end + 1;
      state2.htmlDeclarationEnd = src.lastIndexOf(">", start - 1);
    }
    return -1;
  }
  function html_inline(state2, silent) {
    if (!state2.md.options.html) return false;
    const max = state2.posMax;
    const pos = state2.pos;
    if (state2.src.charCodeAt(pos) !== 60 || pos + 2 >= max) return false;
    let end;
    const ch = state2.src.charCodeAt(pos + 1);
    if (ch === 33 || ch === 63) end = scanSpecial(state2, pos);
    else if (ch === 47 || isLetter(ch)) {
      const match = state2.src.slice(pos).match(HTML_OPEN_CLOSE_TAG_RE);
      end = match ? pos + match[0].length : -1;
    } else return false;
    if (end < 0) return false;
    if (!silent) {
      const token = state2.push("html_inline", "", 0);
      token.content = state2.src.slice(pos, end);
      if (isLinkOpen(token.content)) state2.linkLevel++;
      if (isLinkClose(token.content)) state2.linkLevel--;
    }
    state2.pos = end;
    return true;
  }
  var DIGITAL_RE = /^&#((?:x[a-f0-9]{1,6}|[0-9]{1,7}));/i;
  var NAMED_RE = /^&([a-z][a-z0-9]{1,31});/i;
  function entity(state2, silent) {
    const pos = state2.pos;
    const max = state2.posMax;
    if (state2.src.charCodeAt(pos) !== 38) return false;
    if (pos + 1 >= max) return false;
    if (state2.src.charCodeAt(pos + 1) === 35) {
      const match = state2.src.slice(pos).match(DIGITAL_RE);
      if (match) {
        if (!silent) {
          const code2 = match[1][0].toLowerCase() === "x" ? parseInt(match[1].slice(1), 16) : parseInt(match[1], 10);
          const token = state2.push("text_special", "", 0);
          token.content = isValidEntityCode(code2) ? fromCodePoint(code2) : fromCodePoint(65533);
          token.markup = match[0];
          token.info = "entity";
        }
        state2.pos += match[0].length;
        return true;
      }
    } else {
      const match = state2.src.slice(pos).match(NAMED_RE);
      if (match) {
        const decoded = decodeHTMLStrict(match[0]);
        if (decoded !== match[0]) {
          if (!silent) {
            const token = state2.push("text_special", "", 0);
            token.content = decoded;
            token.markup = match[0];
            token.info = "entity";
          }
          state2.pos += match[0].length;
          return true;
        }
      }
    }
    return false;
  }
  function processDelimiters(delimiters) {
    const openersBottom = {};
    const max = delimiters.length;
    if (!max) return;
    let headerIdx = 0;
    let lastTokenIdx = -2;
    const jumps = [];
    for (let closerIdx = 0; closerIdx < max; closerIdx++) {
      const closer = delimiters[closerIdx];
      jumps.push(0);
      if (delimiters[headerIdx].marker !== closer.marker || lastTokenIdx !== closer.token - 1) headerIdx = closerIdx;
      lastTokenIdx = closer.token;
      closer.length = closer.length || 0;
      if (!closer.close) continue;
      if (!openersBottom.hasOwnProperty(closer.marker)) openersBottom[closer.marker] = [
        -1,
        -1,
        -1,
        -1,
        -1,
        -1
      ];
      const minOpenerIdx = openersBottom[closer.marker][(closer.open ? 3 : 0) + closer.length % 3];
      let openerIdx = headerIdx - jumps[headerIdx] - 1;
      let newMinOpenerIdx = openerIdx;
      for (; openerIdx > minOpenerIdx; openerIdx -= jumps[openerIdx] + 1) {
        const opener = delimiters[openerIdx];
        if (opener.marker !== closer.marker) continue;
        if (opener.open && opener.end < 0) {
          let isOddMatch = false;
          if (opener.close || closer.open) {
            if ((opener.length + closer.length) % 3 === 0) {
              if (opener.length % 3 !== 0 || closer.length % 3 !== 0) isOddMatch = true;
            }
          }
          if (!isOddMatch) {
            const lastJump = openerIdx > 0 && !delimiters[openerIdx - 1].open ? jumps[openerIdx - 1] + 1 : 0;
            jumps[closerIdx] = closerIdx - openerIdx + lastJump;
            jumps[openerIdx] = lastJump;
            closer.open = false;
            opener.end = closerIdx;
            opener.close = false;
            newMinOpenerIdx = -1;
            lastTokenIdx = -2;
            break;
          }
        }
      }
      if (newMinOpenerIdx !== -1) openersBottom[closer.marker][(closer.open ? 3 : 0) + (closer.length || 0) % 3] = newMinOpenerIdx;
    }
  }
  function link_pairs(state2) {
    const tokens_meta = state2.tokens_meta;
    const max = state2.tokens_meta.length;
    processDelimiters(state2.delimiters);
    for (let curr = 0; curr < max; curr++) {
      var _tokens_meta$curr;
      const delimiters = (_tokens_meta$curr = tokens_meta[curr]) === null || _tokens_meta$curr === void 0 ? void 0 : _tokens_meta$curr.delimiters;
      if (delimiters) processDelimiters(delimiters);
    }
  }
  function fragments_join(state2) {
    let curr, last;
    let level = 0;
    const tokens = state2.tokens;
    const max = state2.tokens.length;
    for (curr = last = 0; curr < max; curr++) {
      if (tokens[curr].nesting < 0) level--;
      tokens[curr].level = level;
      if (tokens[curr].nesting > 0) level++;
      if (tokens[curr].type === "text" && curr + 1 < max && tokens[curr + 1].type === "text") tokens[curr + 1].content = tokens[curr].content + tokens[curr + 1].content;
      else {
        if (curr !== last) tokens[last] = tokens[curr];
        last++;
      }
    }
    if (curr !== last) tokens.length = last;
  }
  var _rules = [
    ["text", text],
    ["linkify", linkify],
    ["newline", newline],
    ["escape", escape],
    ["backticks", backtick],
    ["strikethrough", strikethrough_default.tokenize],
    ["emphasis", emphasis_default.tokenize],
    ["link", link],
    ["image", image],
    ["autolink", autolink],
    ["html_inline", html_inline],
    ["entity", entity]
  ];
  var _rules2 = [
    ["balance_pairs", link_pairs],
    ["strikethrough", strikethrough_default.postProcess],
    ["emphasis", emphasis_default.postProcess],
    ["fragments_join", fragments_join]
  ];
  var ParserInline = class {
    constructor() {
      _defineProperty(
        this,
        /**
        * {@link Ruler} instance. Keep configuration of inline rules.
        */
        "ruler",
        new Ruler()
      );
      _defineProperty(
        this,
        /**
        * {@link Ruler} instance. Second ruler used for post-processing
        * (e.g. in emphasis-like rules).
        */
        "ruler2",
        new Ruler()
      );
      _defineProperty(this, "State", StateInline);
      for (let i = 0; i < _rules.length; i++) this.ruler.push(_rules[i][0], _rules[i][1]);
      for (let i = 0; i < _rules2.length; i++) this.ruler2.push(_rules2[i][0], _rules2[i][1]);
    }
    skipToken(state2) {
      const pos = state2.pos;
      const rules = this.ruler.getRules("");
      const len = rules.length;
      const maxNesting = state2.md.options.maxNesting;
      const cache = state2.cache;
      if (typeof cache[pos] !== "undefined") {
        state2.pos = cache[pos];
        return;
      }
      let ok = false;
      if (state2.level < maxNesting) for (let i = 0; i < len; i++) {
        state2.level++;
        ok = rules[i](state2, true);
        state2.level--;
        if (ok) {
          if (pos >= state2.pos) throw new Error("inline rule didn't increment state.pos");
          break;
        }
      }
      else state2.pos = state2.posMax;
      if (!ok) state2.pos++;
      cache[pos] = state2.pos;
    }
    tokenize(state2) {
      const rules = this.ruler.getRules("");
      const len = rules.length;
      const end = state2.posMax;
      const maxNesting = state2.md.options.maxNesting;
      while (state2.pos < end) {
        const prevPos = state2.pos;
        let ok = false;
        if (state2.level < maxNesting) for (let i = 0; i < len; i++) {
          ok = rules[i](state2, false);
          if (ok) {
            if (prevPos >= state2.pos) throw new Error("inline rule didn't increment state.pos");
            break;
          }
        }
        if (ok) {
          if (state2.pos >= end) break;
          continue;
        }
        state2.pending += state2.src[state2.pos++];
      }
      if (state2.pending) state2.pushPending();
    }
    /**
    * Process input string and push inline tokens into `outTokens`
    */
    parse(str, md, env, outTokens) {
      if (!str) return;
      const state2 = new this.State(str, md, env, outTokens);
      this.tokenize(state2);
      const rules = this.ruler2.getRules("");
      const len = rules.length;
      for (let i = 0; i < len; i++) rules[i](state2);
    }
  };
  var config = {
    default: {
      options: {
        html: false,
        xhtmlOut: false,
        breaks: false,
        langPrefix: "language-",
        linkify: false,
        typographer: false,
        quotes: "\u201C\u201D\u2018\u2019",
        highlight: null,
        maxNesting: 100
      },
      components: {
        core: {},
        block: {},
        inline: {}
      }
    },
    zero: {
      options: {
        html: false,
        xhtmlOut: false,
        breaks: false,
        langPrefix: "language-",
        linkify: false,
        typographer: false,
        quotes: "\u201C\u201D\u2018\u2019",
        highlight: null,
        maxNesting: 20
      },
      components: {
        core: { rules: [
          "normalize",
          "block",
          "strip_references",
          "inline",
          "text_join"
        ] },
        block: { rules: ["paragraph"] },
        inline: {
          rules: ["text"],
          rules2: ["balance_pairs", "fragments_join"]
        }
      }
    },
    commonmark: {
      options: {
        html: true,
        xhtmlOut: true,
        breaks: false,
        langPrefix: "language-",
        linkify: false,
        typographer: false,
        quotes: "\u201C\u201D\u2018\u2019",
        highlight: null,
        maxNesting: 20
      },
      components: {
        core: { rules: [
          "normalize",
          "block",
          "strip_references",
          "inline",
          "text_join"
        ] },
        block: { rules: [
          "blockquote",
          "code",
          "fence",
          "heading",
          "hr",
          "html_block",
          "lheading",
          "list",
          "reference",
          "paragraph"
        ] },
        inline: {
          rules: [
            "autolink",
            "backticks",
            "emphasis",
            "entity",
            "escape",
            "html_inline",
            "image",
            "link",
            "newline",
            "text"
          ],
          rules2: [
            "balance_pairs",
            "emphasis",
            "fragments_join"
          ]
        }
      }
    }
  };
  var BAD_PROTO_RE = /^(vbscript|javascript|file|data):/;
  var GOOD_DATA_RE = /^data:image\/(gif|png|jpeg|webp);/;
  var RECODE_HOSTNAME_FOR = [
    "http:",
    "https:",
    "mailto:"
  ];
  var MarkdownIt = class {
    /**
    * Link validation function. CommonMark allows too much in links. By default
    * we disable `javascript:`, `vbscript:`, `file:` schemas, and almost all `data:...` schemas
    * except some embedded image types.
    *
    * You can change this behaviour:
    *
    * @example
    * ```javascript
    * import MarkdownIt from 'markdown-it'
    * const md = new MarkdownIt()
    *
    * // enable everything
    * md.validateLink = function () { return true; }
    * ```
    */
    validateLink(url) {
      const str = url.trim().toLowerCase();
      return BAD_PROTO_RE.test(str) ? GOOD_DATA_RE.test(str) : true;
    }
    /**
    * Function used to encode link url to a machine-readable format,
    * which includes url-encoding, punycode, etc.
    */
    normalizeLink(url) {
      const parsed = parse_default(url, true);
      if (parsed.hostname) {
        if (!parsed.protocol || RECODE_HOSTNAME_FOR.indexOf(parsed.protocol) >= 0) try {
          parsed.hostname = punycode_es6_default.toASCII(parsed.hostname);
        } catch (er) {
        }
      }
      if (parsed.auth) parsed.auth = encode_default(parsed.auth);
      if (parsed.hostname) parsed.hostname = encode_default(parsed.hostname);
      if (parsed.pathname) parsed.pathname = encode_default(parsed.pathname);
      if (parsed.search) parsed.search = encode_default(parsed.search);
      if (parsed.hash) parsed.hash = encode_default(parsed.hash);
      return format(parsed);
    }
    /**
    * Function used to decode link url to a human-readable format`
    */
    normalizeLinkText(url) {
      const parsed = parse_default(url, true);
      if (parsed.hostname) {
        if (!parsed.protocol || RECODE_HOSTNAME_FOR.indexOf(parsed.protocol) >= 0) try {
          parsed.hostname = punycode_es6_default.toUnicode(parsed.hostname);
        } catch (er) {
        }
      }
      return decode_default(format(parsed), decode_default.defaultChars + "%");
    }
    constructor(...args) {
      _defineProperty(
        this,
        /**
        * Instance of {@link ParserInline}. You may need it to add new rules when
        * writing plugins. For simple rules control use {@link MarkdownIt.disable}
        * and {@link MarkdownIt.enable}.
        */
        "inline",
        new ParserInline()
      );
      _defineProperty(
        this,
        /**
        * Instance of {@link ParserBlock}. You may need it to add new rules when
        * writing plugins. For simple rules control use {@link MarkdownIt.disable}
        * and {@link MarkdownIt.enable}.
        */
        "block",
        new ParserBlock()
      );
      _defineProperty(
        this,
        /**
        * Instance of {@link ParserCore} chain executor. You may need it to add new
        * rules when writing plugins. For simple rules control use
        * {@link MarkdownIt.disable} and {@link MarkdownIt.enable}.
        */
        "core",
        new ParserCore()
      );
      _defineProperty(
        this,
        /**
        * Instance of {@link Renderer}. Use it to modify output look. Or to add rendering
        * rules for new token types, generated by plugins.
        *
        * See {@link Renderer} docs and
        * [source code](https://github.com/markdown-it/markdown-it/blob/master/src/renderer.ts).
        *
        * @example
        * ```javascript
        * import MarkdownIt from 'markdown-it'
        * const md = new MarkdownIt()
        *
        * function myToken(tokens, idx, options, env, self) {
        *   //...
        *   return result;
        * };
        *
        * md.renderer.rules['my_token'] = myToken
        * ```
        */
        "renderer",
        new Renderer()
      );
      _defineProperty(
        this,
        /**
        * [linkify-it](https://github.com/markdown-it/linkify-it) instance.
        * Used by [linkify](https://github.com/markdown-it/markdown-it/blob/master/src/rules_core/linkify.ts)
        * rule.
        */
        "linkify",
        new LinkifyIt()
      );
      _defineProperty(
        this,
        /**
        * Assorted utility functions, useful to write plugins. See details
        * [here](https://github.com/markdown-it/markdown-it/blob/master/src/common/utils.ts).
        */
        "utils",
        utils_exports
      );
      _defineProperty(
        this,
        /**
        * Link components parser functions, useful to write plugins. See details
        * [here](https://github.com/markdown-it/markdown-it/blob/master/src/helpers).
        */
        "helpers",
        Object.assign({}, helpers_exports)
      );
      const [presetNameOrOptions, options] = args;
      if (typeof presetNameOrOptions === "string") {
        this.configure(presetNameOrOptions);
        if (options) this.set(options);
      } else {
        this.configure("default");
        this.set(presetNameOrOptions || {});
      }
    }
    /**
    * Set parser options (in the same format as in constructor). Probably, you
    * will never need it, but you can change options after constructor call.
    *
    * __Note:__ To achieve the best possible performance, don't modify a
    * `markdown-it` instance options on the fly. If you need multiple configurations
    * it's best to create multiple instances and initialize each with separate
    * config.
    *
    * @example
    * ```javascript
    * import MarkdownIt from 'markdown-it'
    *
    * const md = new MarkdownIt()
    *   .set({ html: true, breaks: true })
    *   .set({ typographer: true })
    * ```
    */
    set(options) {
      Object.assign(this.options, options);
      return this;
    }
    /**
    * Batch load of all options and compenent settings. This is internal method,
    * and you probably will not need it. But if you will - see available presets
    * and data structure [here](https://github.com/markdown-it/markdown-it/tree/master/src/presets)
    *
    * We strongly recommend to use presets instead of direct config loads. That
    * will give better compatibility with next versions.
    */
    configure(presets) {
      let p;
      if (typeof presets === "string") {
        const presetName = presets;
        p = config[presetName];
        if (!p) throw new Error(`Wrong 'markdown-it' preset "${presetName}", check name`);
      } else p = presets;
      if (!p) throw new Error("Wrong `markdown-it` preset, can't be empty");
      if (p.options) this.options = { ...p.options };
      const components = p.components;
      if (components) {
        var _components$inline;
        [
          "core",
          "block",
          "inline"
        ].forEach((name) => {
          var _components$name;
          const rules = (_components$name = components[name]) === null || _components$name === void 0 ? void 0 : _components$name.rules;
          if (rules) this[name].ruler.enableOnly(rules);
        });
        const rules2 = (_components$inline = components.inline) === null || _components$inline === void 0 ? void 0 : _components$inline.rules2;
        if (rules2) this.inline.ruler2.enableOnly(rules2);
      }
      return this;
    }
    /**
    * Enable list or rules. It will automatically find appropriate components,
    * containing rules with given names. If rule not found, and `ignoreInvalid`
    * not set - throws exception.
    *
    * @example
    * ```javascript
    * import MarkdownIt from 'markdown-it'
    *
    * const md = new MarkdownIt()
    *   .enable(['sub', 'sup'])
    *   .disable('smartquotes')
    * ```
    */
    enable(list2, ignoreInvalid = false) {
      let result = [];
      if (!Array.isArray(list2)) list2 = [list2];
      [
        "core",
        "block",
        "inline"
      ].forEach((chain) => {
        result = result.concat(this[chain].ruler.enable(list2, true));
      });
      result = result.concat(this.inline.ruler2.enable(list2, true));
      const missed = list2.filter((name) => result.indexOf(name) < 0);
      if (missed.length && !ignoreInvalid) throw new Error(`MarkdownIt. Failed to enable unknown rule(s): ${missed}`);
      return this;
    }
    /**
    * The same as {@link MarkdownIt.enable}, but turn specified rules off.
    */
    disable(list2, ignoreInvalid = false) {
      let result = [];
      if (!Array.isArray(list2)) list2 = [list2];
      [
        "core",
        "block",
        "inline"
      ].forEach((chain) => {
        result = result.concat(this[chain].ruler.disable(list2, true));
      });
      result = result.concat(this.inline.ruler2.disable(list2, true));
      const missed = list2.filter((name) => result.indexOf(name) < 0);
      if (missed.length && !ignoreInvalid) throw new Error(`MarkdownIt. Failed to disable unknown rule(s): ${missed}`);
      return this;
    }
    /**
    * Load specified plugin with given params into current parser instance.
    * It's just a sugar to call `plugin(md, params)` with curring.
    *
    * @example
    * ```javascript
    * import MarkdownIt from 'markdown-it'
    * import iterator from 'markdown-it-for-inline'
    *
    * const md = new MarkdownIt()
    *   .use(iterator, 'foo_replace', 'text', function (tokens, idx) {
    *     tokens[idx].content = tokens[idx].content.replace(/foo/g, 'bar')
    *   })
    * ```
    */
    use(plugin, ...params) {
      plugin.apply(plugin, [this, ...params]);
      return this;
    }
    /**
    * Parse input string and return list of block tokens (special token type
    * "inline" will contain list of inline tokens). You should not call this
    * method directly, until you write custom renderer (for example, to produce
    * AST).
    *
    * `env` is used to pass data between "distributed" rules and return additional
    * metadata like reference info, needed for the renderer. It also can be used to
    * inject data in specific cases. Usually, you will be ok to pass `{}`,
    * and then pass updated object to renderer.
    */
    parse(src, env) {
      if (typeof src !== "string") throw new Error("Input data should be a String");
      const state2 = new this.core.State(src, this, env);
      this.core.process(state2);
      return state2.tokens;
    }
    /**
    * Render markdown string into html. It does all magic for you :).
    *
    * `env` can be used to inject additional metadata (`{}` by default).
    * But you will not need it with high probability. See also comment
    * in {@link MarkdownIt.parse}.
    */
    render(src, env = {}) {
      return this.renderer.render(this.parse(src, env), this.options, env);
    }
    /**
    * The same as {@link MarkdownIt.parse} but skip all block rules. It returns
    * the block tokens list with the single `inline` element, containing parsed
    * inline tokens in `children` property. Also updates `env` object.
    */
    parseInline(src, env) {
      const state2 = new this.core.State(src, this, env);
      state2.inlineMode = true;
      this.core.process(state2);
      return state2.tokens;
    }
    /**
    * Similar to {@link MarkdownIt.render} but for single paragraph content.
    * Result will NOT be wrapped into `<p>` tags.
    */
    renderInline(src, env = {}) {
      return this.renderer.render(this.parseInline(src, env), this.options, env);
    }
  };
  _defineProperty(MarkdownIt, "Token", Token);
  _defineProperty(MarkdownIt, "Ruler", Ruler);
  _defineProperty(MarkdownIt, "Renderer", Renderer);
  _defineProperty(MarkdownIt, "ParserCore", ParserCore);
  _defineProperty(MarkdownIt, "StateCore", StateCore);
  _defineProperty(MarkdownIt, "ParserBlock", ParserBlock);
  _defineProperty(MarkdownIt, "StateBlock", StateBlock);
  _defineProperty(MarkdownIt, "ParserInline", ParserInline);
  _defineProperty(MarkdownIt, "StateInline", StateInline);
  var MarkdownItCallable = callable(MarkdownIt);

  // desktop/components/markdown-preview.mjs
  function isImageLinkSource(src) {
    const raw = String(src || "").trim();
    if (!raw || /^(?:javascript|vbscript|mailto|tel):/i.test(raw)) return false;
    if (/^data:image\/(?:png|jpe?g|webp|gif|svg\+xml);base64,/i.test(raw)) return true;
    const base2 = raw.split(/[?#]/)[0];
    let decoded = base2;
    try {
      decoded = decodeURIComponent(base2);
    } catch {
    }
    return /\.(?:png|jpe?g|webp|gif|svg)$/i.test(decoded) || /\.(?:png|jpe?g|webp|gif|svg)~[^/]*$/i.test(decoded);
  }
  function createPreview(options = {}, { imageSlot = false } = {}) {
    const preview2 = new MarkdownItCallable({ html: false, ...options });
    preview2.renderer.rules.link_open = (tokens, idx) => {
      if (imageSlot) {
        const href = tokens[idx]?.attrGet("href") || "";
        const label = String(tokens[idx + 1]?.content || "").trim();
        if (isImageLinkSource(href) || /^(?:image|screenshot|photo|picture|图片|截图)$/i.test(label)) {
          return `<span class="mw-md-image-slot" data-image-src="${preview2.utils.escapeHtml(href)}">\u56FE\u7247\uFF1A`;
        }
      }
      return '<span class="markdown-preview-link">';
    };
    preview2.renderer.rules.link_close = () => "</span>";
    preview2.renderer.rules.image = (tokens, index) => {
      const token = tokens[index];
      if (!imageSlot) return "<span>" + preview2.utils.escapeHtml("\u56FE\u7247\uFF1A" + token.content) + "</span>";
      const src = token.attrGet("src") || "";
      return `<span class="mw-md-image-slot" data-image-src="${preview2.utils.escapeHtml(src)}">\u56FE\u7247\uFF1A${preview2.utils.escapeHtml(token.content || "")}</span>`;
    };
    return preview2;
  }
  var preview = createPreview();
  var messagePreview = createPreview({ breaks: true }, { imageSlot: true });
  var renderMarkdownMessage = (text2) => messagePreview.render(text2 ?? "");

  // desktop/components/automation-format.mjs
  function decodeXmlEntities(s) {
    return String(s || "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  }
  function escapeHtml2(s) {
    return String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
  }
  function tagValue(inner, tag) {
    const m = String(inner || "").match(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`));
    return m ? decodeXmlEntities(m[1]).trim() : "";
  }
  function decisionView(decision) {
    const raw = String(decision || "").trim();
    const upper = raw.toUpperCase();
    if (upper === "DONT_NOTIFY") return { label: "\u9759\u9ED8", cls: "is-silent", title: "DONT_NOTIFY\uFF08\u540E\u53F0\u5DF2\u6267\u884C\uFF0C\u4E0D\u901A\u77E5\uFF09" };
    if (upper === "NOTIFY") return { label: "\u9700\u901A\u77E5", cls: "is-notify", title: "NOTIFY\uFF08\u9700\u8981\u7528\u6237\u5173\u6CE8\uFF09" };
    return { label: escapeHtml2(raw || "\u5DF2\u8BB0\u5F55"), cls: "is-other", title: escapeHtml2(raw) };
  }
  function isInsideCodeFence(textBefore) {
    const fences = String(textBefore || "").match(/^[ \t]*```/gm);
    return Boolean(fences && fences.length % 2 === 1);
  }
  function parseAutomationMessage(input) {
    const raw = String(input ?? "").trim();
    if (!raw) return null;
    if (raw.startsWith("<external_automation_run>") && raw.endsWith("</external_automation_run>")) {
      const inner = raw.slice("<external_automation_run>".length, -"</external_automation_run>".length);
      const instructions = tagValue(inner, "instructions");
      if (instructions) return { kind: "instruction", instructions };
      return null;
    }
    if (!raw.includes("<heartbeat>") || !raw.endsWith("</heartbeat>")) return null;
    const re = /<heartbeat>([\s\S]*?)<\/heartbeat>/g;
    let m;
    let found = null;
    while ((m = re.exec(raw)) !== null) {
      const linePrefix = raw.slice(raw.lastIndexOf("\n", m.index - 1) + 1, m.index);
      if (linePrefix.trim() !== "") continue;
      if (raw.slice(m.index + m[0].length).trim() !== "") continue;
      if (isInsideCodeFence(raw.slice(0, m.index))) continue;
      const decision = tagValue(m[1], "decision");
      const message = tagValue(m[1], "message");
      if (!decision || !message) continue;
      found = { before: raw.slice(0, m.index).trim(), decision, message };
    }
    if (found) return { kind: "heartbeat", ...found };
    return null;
  }
  function isAutomationMessage(input) {
    return Boolean(parseAutomationMessage(input));
  }
  function renderMessageHtml(input) {
    const parsed = parseAutomationMessage(input);
    if (!parsed) return renderMarkdownMessage(typeof input === "string" ? input : "");
    if (parsed.kind === "instruction") {
      return `<div class="ah-auto ah-auto-instruction"><div class="ah-auto-head"><span class="ah-auto-title">\u81EA\u52A8\u89C4\u5212\u6307\u4EE4</span></div><div class="ah-auto-content">${renderMarkdownMessage(parsed.instructions)}</div></div>`;
    }
    const dv = decisionView(parsed.decision);
    const headHtml = `<div class="ah-auto-head"><span class="ah-auto-title">\u81EA\u52A8\u89C4\u5212</span><span class="ah-auto-pill ${dv.cls}" title="${escapeHtml2(dv.title)}">${dv.label}</span></div>`;
    const blockHtml = `<div class="ah-auto ah-auto-result">${headHtml}<div class="ah-auto-content">${renderMarkdownMessage(parsed.message)}</div></div>`;
    if (!parsed.before) return blockHtml;
    return `${renderMarkdownMessage(parsed.before)}<div class="ah-auto ah-auto-foot">${blockHtml}</div>`;
  }

  // desktop/mw/components/session-image-paths.mjs
  var EXT = "(?:png|jpe?g|webp|gif|svg)";
  var EXT_RE = new RegExp(`\\.${EXT}$`, "i");
  var ABSISH_RE = new RegExp(`^(?:file://|\\/|~\\/|\\.\\.?\\/)[^\\n]*\\.${EXT}$`, "i");
  function cleanCandidate(raw) {
    let v = String(raw || "").trim();
    if (v.startsWith("`") && v.endsWith("`") || v.startsWith('"') && v.endsWith('"') || v.startsWith("'") && v.endsWith("'")) {
      v = v.slice(1, -1).trim();
    }
    v = v.replace(/[。；，,;]+$/, "").trim();
    if (v.endsWith("\uFF09") && EXT_RE.test(v.slice(0, -1))) v = v.slice(0, -1).trim();
    return v;
  }
  function extractImagePaths(text2, { max = 6 } = {}) {
    const out = [];
    const seen = /* @__PURE__ */ new Set();
    const push = (v) => {
      const c = cleanCandidate(v);
      if (!c || c.length > 1024 || !EXT_RE.test(c)) return;
      const key = c.replace(/^file:\/\//i, "").replace(/\/+/g, "/");
      if (seen.has(key)) return;
      seen.add(key);
      out.push(c);
    };
    const s = String(text2 || "");
    for (const m of s.matchAll(/`([^`\n]{2,600})`/g)) push(m[1]);
    for (const m of s.matchAll(/(?:文件路径|图片路径|保存路径|输出路径|图片地址|路径|Path|Image\s*path)\s*[*_]*\s*[:：]\s*([^\n]+)/gi)) {
      const rest = m[1];
      const code2 = rest.match(/`([^`]+)`/);
      if (code2) {
        push(code2[1]);
        continue;
      }
      const p = rest.match(new RegExp(`((?:file:\\/\\/|\\/|~\\/|\\.\\.?\\/)[^\\n\`"'<>\uFF0C\u3002\uFF1B]*?\\.${EXT})(?=$|[\\s\uFF0C\u3002\uFF1B)\uFF09])`, "i"));
      if (p) push(p[1]);
      else push(rest);
    }
    for (const line of s.split(/\r?\n/)) {
      const t = line.trim().replace(/^[-*•]\s+/, "").trim();
      if (!t || t.length > 1024) continue;
      if (ABSISH_RE.test(cleanCandidate(t))) push(t);
      else if (new RegExp(`^[^\\s/\\\\]{1,160}\\.${EXT}$`, "i").test(t)) push(t);
    }
    return out.slice(0, max);
  }

  // desktop/mobile/transport.mjs
  function httpToWsBase(httpUrl) {
    try {
      const u = new URL(httpUrl);
      u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
      u.pathname = "/ws";
      u.search = "";
      u.hash = "";
      return u.toString();
    } catch {
      return "";
    }
  }
  var DEFAULT_PUBLIC_RELAY_WS = "wss://ah-relay.kfxh.work/ws/mobile";
  function isNativeShell() {
    return Boolean(globalThis.Capacitor?.isNativePlatform?.()) || globalThis.__AGENTHUB_NATIVE_SHELL__ === true;
  }
  function defaultRelayWsFromLocation(loc = globalThis.location) {
    if (isNativeShell() && (!loc?.host || loc.hostname === "localhost" || loc.hostname === "127.0.0.1")) {
      return DEFAULT_PUBLIC_RELAY_WS;
    }
    const proto = loc.protocol === "https:" ? "wss:" : "ws:";
    return `${proto}//${loc.host}/ws/mobile`;
  }
  var MobileTransport = class {
    constructor({ onEvent, onState, onResync }) {
      this.ws = null;
      this.cfg = null;
      this.pending = /* @__PURE__ */ new Map();
      this.rpcSeq = 1;
      this.authenticated = false;
      this.token = "";
      this.deviceId = "";
      this.lastSeq = null;
      this.epoch = null;
      this.manualClose = false;
      this.reconnectTimer = null;
      this.heartbeatTimer = null;
      this.retryMs = 1e3;
      this.lastPongAt = 0;
      this.onEvent = onEvent || (() => {
      });
      this.onState = onState || (() => {
      });
      this.onResync = onResync || (() => {
      });
    }
    configure(cfg, { token = "", deviceId = "", lastSeq = null } = {}) {
      this.cfg = cfg;
      this.token = token;
      this.deviceId = deviceId || cfg.deviceId || "";
      this.lastSeq = Number.isInteger(lastSeq) ? lastSeq : null;
    }
    get connected() {
      return Boolean(this.ws && this.ws.readyState === WebSocket.OPEN && this.authenticated);
    }
    connect({ token, pairCode } = {}) {
      this.manualClose = false;
      if (token !== void 0) this.token = token;
      clearTimeout(this.reconnectTimer);
      clearInterval(this.heartbeatTimer);
      this.closeSocket();
      this.onState({ state: "connecting", channel: this.cfg?.channel || "" });
      const wsUrl = this.cfg?.wsUrl;
      if (!wsUrl) {
        this.onState({ state: "offline", error: "\u7F3A\u5C11\u8FDE\u63A5\u5730\u5740" });
        return Promise.reject(new Error("\u7F3A\u5C11\u8FDE\u63A5\u5730\u5740"));
      }
      const ws2 = new WebSocket(wsUrl);
      this.ws = ws2;
      this.authenticated = false;
      const ready = new Promise((resolve, reject2) => {
        this._readyResolve = resolve;
        this._readyReject = reject2;
      });
      const openTimer = setTimeout(() => {
        if (!this.authenticated) {
          try {
            ws2.close(4e3, "connect timeout");
          } catch {
          }
          reject(new Error("\u8FDE\u63A5\u684C\u9762\u7AEF\u8D85\u65F6"));
        }
      }, 8e3);
      ws2.addEventListener("open", () => {
        if (this.ws !== ws2) return;
        this.lastPongAt = Date.now();
        try {
          if (this.cfg.channel === "relay") {
            ws2.send(JSON.stringify({ type: "connect-host", deviceId: this.deviceId || this.cfg.deviceId || "" }));
          }
          if (pairCode) {
            ws2.send(JSON.stringify({ type: "pair", code: pairCode, name: mobileDeviceLabel() }));
          } else {
            ws2.send(JSON.stringify({ type: "hello", token: this.token, afterSeq: this.lastSeq ?? void 0 }));
          }
        } catch {
        }
        this.heartbeatTimer = setInterval(() => {
          if (this.ws !== ws2 || ws2.readyState !== WebSocket.OPEN) return;
          if (Date.now() - this.lastPongAt > 6e4) {
            try {
              ws2.close(4e3, "heartbeat timeout");
            } catch {
            }
            return;
          }
          try {
            ws2.send(JSON.stringify({ type: "ping", t: Date.now() }));
          } catch {
          }
        }, 2e4);
      });
      ws2.addEventListener("message", (event) => {
        if (this.ws !== ws2) return;
        this.lastPongAt = Date.now();
        let msg;
        try {
          msg = typeof event.data === "string" ? JSON.parse(event.data) : null;
        } catch {
          return;
        }
        if (!msg || typeof msg !== "object") return;
        if (msg.type === "paired") {
          clearTimeout(openTimer);
          this.authenticated = true;
          this.token = msg.token;
          this.retryMs = 1e3;
          this.onState({ state: "paired", token: msg.token, deviceId: msg.deviceId, mobileDeviceId: msg.mobileDeviceId, deviceName: msg.name, channel: this.cfg.channel });
          this.onState({ state: "online", channel: this.cfg.channel, deviceName: msg.name });
          this._readyResolve?.(msg);
          return;
        }
        if (msg.type === "hello-ok") {
          clearTimeout(openTimer);
          this.authenticated = true;
          this.retryMs = 1e3;
          this.onState({ state: "online", channel: this.cfg.channel, deviceName: msg.deviceName || "" });
          this._readyResolve?.(msg);
          return;
        }
        if (msg.type === "auth-error") {
          clearTimeout(openTimer);
          this.onState({ state: "auth-error", error: msg.error || "\u8BA4\u8BC1\u5931\u8D25" });
          this._readyReject?.(new Error(msg.error || "\u8BA4\u8BC1\u5931\u8D25"));
          this._readyResolve = null;
          try {
            ws2.close(4003, "auth error");
          } catch {
          }
          return;
        }
        if (msg.type === "host-offline") {
          clearTimeout(openTimer);
          const err = new Error(msg.error || "\u684C\u9762\u7AEF\u4E0D\u5728\u7EBF");
          this.onState({ state: "host-offline", error: err.message });
          this._readyReject?.(err);
          this._readyResolve = null;
          return;
        }
        if (msg.type === "pong") return;
        if (msg.type === "resync") {
          this.onResync(msg.reason || "resync");
          return;
        }
        if (msg.type === "event") {
          if (this.epoch && msg.epoch && this.epoch !== msg.epoch) {
            this.epoch = msg.epoch;
            this.lastSeq = msg.seq;
            this.onResync("epoch-changed");
            return;
          }
          this.epoch = msg.epoch || this.epoch;
          if (Number.isInteger(msg.seq)) this.lastSeq = msg.seq;
          this.onEvent(msg.event || {}, msg.seq);
          return;
        }
        if (msg.type === "rpc-res") {
          const item = this.pending.get(msg.id);
          if (!item) return;
          this.pending.delete(msg.id);
          clearTimeout(item.timer);
          if (msg.error) item.reject(Object.assign(new Error(msg.error), { status: msg.status }));
          else item.resolve(msg.data);
        }
      });
      ws2.addEventListener("close", () => {
        clearTimeout(openTimer);
        if (this.ws !== ws2) return;
        this.authenticated = false;
        clearInterval(this.heartbeatTimer);
        for (const [, item] of this.pending) {
          clearTimeout(item.timer);
          item.reject(new Error("\u8FDE\u63A5\u5DF2\u65AD\u5F00\uFF0C\u6B63\u5728\u81EA\u52A8\u91CD\u8FDE\u2026"));
        }
        this.pending.clear();
        if (this.manualClose) return;
        this._readyReject?.(new Error("\u8FDE\u63A5\u5DF2\u65AD\u5F00"));
        this.scheduleReconnect();
      });
      ws2.addEventListener("error", () => {
      });
      return ready;
    }
    scheduleReconnect() {
      if (this.manualClose) return;
      this.onState({ state: "reconnecting", retryMs: this.retryMs });
      clearTimeout(this.reconnectTimer);
      const delay = this.retryMs;
      this.retryMs = Math.min(15e3, Math.round(this.retryMs * 1.7));
      this.reconnectTimer = setTimeout(() => {
        if (this.manualClose) return;
        this.connect({ token: this.token }).catch(() => {
        });
      }, delay);
    }
    closeSocket() {
      if (this.ws) {
        const old = this.ws;
        this.ws = null;
        try {
          old.close(1e3, "switch");
        } catch {
        }
      }
    }
    disconnect() {
      this.manualClose = true;
      clearTimeout(this.reconnectTimer);
      clearInterval(this.heartbeatTimer);
      for (const [, item] of this.pending) {
        clearTimeout(item.timer);
        item.reject(new Error("\u5DF2\u65AD\u5F00\u8FDE\u63A5"));
      }
      this.pending.clear();
      this.closeSocket();
    }
    call(method, params = {}) {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.authenticated) {
        return Promise.reject(new Error("\u5C1A\u672A\u8FDE\u63A5\u5230\u684C\u9762\u7AEF"));
      }
      const id = this.rpcSeq++;
      const isSend = method === "mwAgentSessionSend";
      const timeoutMs = isSend ? 15 * 6e4 : method === "mwAgentSessionsSync" || method === "mwAgentSessionOpen" ? 12e4 : 25e3;
      const promise = new Promise((resolve, reject2) => {
        const timer = setTimeout(() => {
          this.pending.delete(id);
          reject2(new Error(isSend ? "\u53D1\u9001\u54CD\u5E94\u8D85\u65F6\uFF0C\u6B63\u5728\u540E\u53F0\u6838\u5BF9\u7ED3\u679C\u2026" : "\u8BF7\u6C42\u54CD\u5E94\u8D85\u65F6"));
        }, timeoutMs);
        this.pending.set(id, { resolve, reject: reject2, timer });
      });
      try {
        this.ws.send(JSON.stringify({ type: "rpc", id, method, params }));
      } catch (err) {
        const item = this.pending.get(id);
        this.pending.delete(id);
        clearTimeout(item?.timer);
        throw err;
      }
      return promise;
    }
  };
  function mobileDeviceLabel() {
    const ua = navigator.userAgent || "";
    if (/iPhone/i.test(ua)) return "iPhone";
    if (/iPad/i.test(ua)) return "iPad";
    if (/Android/i.test(ua)) return "Android \u624B\u673A";
    return "\u79FB\u52A8\u6D4F\u89C8\u5668";
  }

  // desktop/mobile/brand-assets.mjs
  var BRAND_LOGO = "data:image/png;base64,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";
  var AGENT_LOGOS = {
    "codex": "data:image/png;base64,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",
    "doubao": "data:image/png;base64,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",
    "workbuddy": "data:image/png;base64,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",
    "ruyi": "data:image/png;base64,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"
  };
  function agentLogoDataUrl(type) {
    const k = String(type || "").toLowerCase();
    const key = k === "dsh" ? "ruyi" : k;
    return AGENT_LOGOS[key] || "";
  }

  // desktop/mobile/cache-logic.mjs
  var DEFAULT_MAX_CACHE_ITEMS = 300;
  var DEFAULT_OVERLAP = 50;
  function maxSeqOf(messages) {
    let max = 0;
    for (const m of Array.isArray(messages) ? messages : []) {
      const s = Number(m?.seq) || 0;
      if (s > max) max = s;
    }
    return max;
  }
  function nextFromSeq(cachedMessages, overlap = DEFAULT_OVERLAP) {
    const maxSeq = maxSeqOf(cachedMessages);
    if (maxSeq <= 0) return 0;
    return Math.max(1, maxSeq - Math.max(1, overlap) + 1);
  }
  function mergeSessionMessages(existing, incoming, { isFull = false, totalMessages = 0, minSeq = 0, maxSeq = 0, maxCacheItems = DEFAULT_MAX_CACHE_ITEMS } = {}) {
    const prev = Array.isArray(existing) ? existing : [];
    const inc = Array.isArray(incoming) ? incoming : [];
    const bySeq = /* @__PURE__ */ new Map();
    if (!isFull) {
      for (const m of prev) {
        const seq = Number(m?.seq) || 0;
        if (seq > 0) bySeq.set(seq, m);
      }
    }
    const serverBodies = /* @__PURE__ */ new Set();
    for (const m of inc) {
      const seq = Number(m?.seq) || 0;
      if (seq > 0) {
        bySeq.set(seq, m);
        serverBodies.add(m?.body);
      }
    }
    const sorted = [...bySeq.values()].sort((a, b) => (Number(a.seq) || 0) - (Number(b.seq) || 0));
    const trimmed = sorted.length > maxCacheItems ? sorted.slice(sorted.length - maxCacheItems) : sorted;
    const optimistic = (isFull ? prev : prev).filter((m) => m?.localOptimistic && !serverBodies.has(m.body));
    const merged = [...trimmed, ...optimistic];
    if (isFull || totalMessages <= 0) return { messages: merged, needsFullReload: false };
    const realCount = trimmed.length;
    let needsFull = false;
    if (totalMessages <= maxCacheItems) {
      needsFull = realCount !== totalMessages || minSeq > 0 && Number(trimmed[0]?.seq || 0) !== minSeq;
    } else {
      needsFull = maxSeq > 0 && Number(trimmed[trimmed.length - 1]?.seq || 0) < maxSeq;
    }
    return { messages: merged, needsFullReload: needsFull };
  }
  function mergeDetailPayload(currentDetail, responseData, requestedFromSeq = 0) {
    const curMsgs = Array.isArray(currentDetail?.messages) ? currentDetail.messages : [];
    const inc = Array.isArray(responseData?.messages) ? responseData.messages : [];
    const isFull = !(requestedFromSeq > 0);
    const totalMessages = Number.isFinite(Number(responseData?.totalMessages)) ? Number(responseData.totalMessages) : isFull ? inc.length : 0;
    const { messages, needsFullReload } = mergeSessionMessages(curMsgs, inc, {
      isFull,
      totalMessages,
      minSeq: Number(responseData?.minSeq) || 0,
      maxSeq: Number(responseData?.maxSeq) || 0
    });
    return {
      detail: { ...responseData, session: responseData?.session || currentDetail?.session || null, messages },
      needsFullReload
    };
  }
  function rubberBandDx(dx, width, atStart, atEnd) {
    const w = Math.max(1, Number(width) || 1);
    const limited = Math.max(-w * 1.2, Math.min(w * 1.2, Number(dx) || 0));
    const outOfBounds = limited > 0 && atStart || limited < 0 && atEnd;
    return outOfBounds ? limited * 0.22 : limited * 0.88;
  }
  function swipeTargetIndex(current, count, dx, velocity = 0, width = 360) {
    if (count <= 1) return 0;
    const cur = Math.max(0, Math.min(count - 1, current));
    const w = Math.max(1, Number(width) || 1);
    const threshold = Math.max(56, w * 0.16);
    const forward = dx <= -threshold && dx < -threshold * 0.35 || velocity <= -1100 && dx < 0;
    const backward = dx >= threshold && dx > threshold * 0.35 || velocity >= 1100 && dx > 0;
    const next = forward ? cur + 1 : backward ? cur - 1 : cur;
    return Math.max(0, Math.min(count - 1, next));
  }
  function indicatorProgressForDrag(current, count, dx, width = 360) {
    if (count <= 1) return 0;
    const cur = Math.max(0, Math.min(count - 1, current));
    const w = Math.max(1, Number(width) || 1);
    const step = Math.max(-1, Math.min(1, -dx / (w * 0.72)));
    return Math.max(0, Math.min(count - 1, cur + step));
  }

  // desktop/mobile/cache.mjs
  var DB_NAME = "agenthub-mobile-cache-v1";
  var STORE = "kv";
  var MEM_LIMIT = 120;
  var mem = /* @__PURE__ */ new Map();
  var writeTimers = /* @__PURE__ */ new Map();
  var dbPromise = null;
  function openDb() {
    if (dbPromise) return dbPromise;
    if (typeof indexedDB === "undefined") {
      dbPromise = Promise.resolve(null);
      return dbPromise;
    }
    dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          try {
            if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
          } catch {
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return dbPromise;
  }
  function touchMem(key, value) {
    if (mem.has(key)) mem.delete(key);
    mem.set(key, value);
    while (mem.size > MEM_LIMIT) {
      const oldest = mem.keys().next().value;
      mem.delete(oldest);
    }
  }
  async function cacheGet(key) {
    if (mem.has(key)) {
      const v = mem.get(key);
      touchMem(key, v);
      return v;
    }
    const db = await openDb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE, "readonly");
        const req = tx.objectStore(STORE).get(key);
        req.onsuccess = () => {
          const val = req.result?.value ?? null;
          if (val != null) touchMem(key, val);
          resolve(val);
        };
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }
  function cacheSet(key, value, { debounceMs = 260 } = {}) {
    touchMem(key, value);
    const prev = writeTimers.get(key);
    if (prev) clearTimeout(prev);
    const t = setTimeout(async () => {
      writeTimers.delete(key);
      const db = await openDb();
      if (!db) return;
      try {
        const tx = db.transaction(STORE, "readwrite");
        tx.objectStore(STORE).put({ value, ts: Date.now() }, key);
      } catch {
      }
    }, debounceMs);
    if (typeof t === "object" && t && typeof t.unref === "function") t.unref();
    writeTimers.set(key, t);
  }

  // desktop/mobile/main.mjs
  var STORAGE_KEY = "ah.mobile.session.v1";
  var TYPE_LABELS = { codex: "Codex", doubao: "\u8C46\u5305", workbuddy: "WorkBuddy", ruyi: "\u5982\u610F", dsh: "\u5982\u610F" };
  var TYPE_CLASS = (t) => ["codex", "doubao", "workbuddy"].includes(t) ? t : "other";
  var typeLabel = (t) => TYPE_LABELS[t] || t || "\u672A\u77E5";
  var app = document.getElementById("app");
  var state = {
    screen: "sessions",
    // sessions | notices | me | detail
    conn: "booting",
    // booting | connecting | online | reconnecting | host-offline | auth-error
    connMsg: "",
    channel: "",
    // lan | relay
    tab: "sessions",
    list: null,
    query: "",
    agentType: "all",
    unreadOnly: false,
    pinnedOnly: false,
    seenTypes: /* @__PURE__ */ new Set(),
    detailId: "",
    detail: null,
    loadingDetail: false,
    notices: null,
    board: null,
    boardView: "project",
    boardLoading: false,
    boardError: "",
    boardExpanded: /* @__PURE__ */ new Set(),
    sendingIds: /* @__PURE__ */ new Set(),
    syncing: false,
    toast: "",
    pairingUrlError: "",
    draft: "",
    draftById: {},
    handoffSending: false
  };
  var imageCache = /* @__PURE__ */ new Map();
  var transport = null;
  var saved = loadSaved();
  var pollTimer = null;
  var pushTimer = null;
  var liveTimer = null;
  var searchTimer = null;
  var toastTimer = null;
  var lastListHash = "";
  var lastMsgHash = "";
  var bootPairInput = "";
  var currentWsUrl = "";
  var currentChannel = "";
  var detailMemCache = /* @__PURE__ */ new Map();
  var listMemCache = /* @__PURE__ */ new Map();
  var freshListKeys = /* @__PURE__ */ new Set();
  var detailFetchInFlight = false;
  var detailFetchQueued = null;
  var detailCacheWriteTimer = null;
  var typeIndicatorAnim = null;
  var lastIndicatorBox = null;
  var h5ModelCatalogCache = null;
  var detailNewBelow = 0;
  function loadSaved() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY) || "null") || null;
    } catch {
      return null;
    }
  }
  function persistSaved() {
    try {
      if (saved?.token) localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
      else localStorage.removeItem(STORAGE_KEY);
    } catch {
    }
  }
  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === void 0 || v === null || v === false) continue;
      if (k === "class") node.className = v;
      else if (k === "text") node.textContent = v;
      else if (k === "html") node.innerHTML = v;
      else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === "value") node.value = v;
      else if (k === "checked") node.checked = Boolean(v);
      else if (k === "disabled") node.disabled = Boolean(v);
      else node.setAttribute(k, String(v));
    }
    for (const child of [].concat(children)) {
      if (child === null || child === void 0 || child === false) continue;
      node.append(child.nodeType ? child : document.createTextNode(String(child)));
    }
    return node;
  }
  function toast(msg) {
    state.toast = String(msg || "");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      state.toast = "";
      drawToast();
    }, 3600);
    drawToast();
  }
  var handoffDrafts = /* @__PURE__ */ new Map();
  function handoffDraftOf(sessionId) {
    if (!handoffDrafts.has(sessionId)) handoffDrafts.set(sessionId, { targets: [] });
    return handoffDrafts.get(sessionId);
  }
  function handoffTargetGroup(t) {
    if (t.kind === "a2a") return "a2a:" + String(t.ref || t.url || "").trim().toLowerCase();
    const type = String(t.agentType || (t.kind === "new" ? String(t.ref || "").replace(/^new:/, "") : "codex")).trim();
    return type ? "type:" + type : "";
  }
  function toggleHandoffTarget(sessionId, target) {
    const draft = handoffDraftOf(sessionId);
    const key = handoffTargetGroup(target);
    const idx = key ? draft.targets.findIndex((t) => handoffTargetGroup(t) === key) : -1;
    if (idx >= 0) {
      if (draft.targets[idx].kind === target.kind && draft.targets[idx].ref === target.ref) draft.targets.splice(idx, 1);
      else draft.targets.splice(idx, 1, target);
    } else if (draft.targets.length >= 5) {
      toast("\u5355\u6B21\u6700\u591A\u540C\u65F6\u4EA4\u63A5\u7ED9 5 \u4E2A\u4E0D\u540C\u667A\u80FD\u4F53");
      return;
    } else {
      draft.targets.push(target);
    }
    drawComposer();
  }
  function openHandoffSheet(sessionId) {
    const mask = el("div", { class: "m-sheet-mask", onClick: (e) => {
      if (e.target === e.currentTarget) mask.remove();
    } });
    const statusEl = el("p", { class: "m-sheet-status", text: "\u6B63\u5728\u52A0\u8F7D\u4EA4\u63A5\u76EE\u6807\u2026" });
    const searchEl = el("input", { class: "m-sheet-input m-handoff-search", type: "search", placeholder: "\u641C\u7D22\u4F1A\u8BDD\u6807\u9898\u6216\u667A\u80FD\u4F53\u2026", value: "" });
    const chipsHost = el("div", { class: "m-handoff-chips" });
    const listHost = el("div", { class: "m-handoff-list" });
    const closeBtn = el("button", { type: "button", class: "m-btn-small", text: "\u5B8C\u6210", onClick: () => mask.remove() });
    const card = el("div", { class: "m-sheet-card m-handoff-sheet", onClick: (e) => e.stopPropagation() }, [
      el("div", { class: "m-sheet-head" }, [el("strong", { text: "\uFF20 \u4EA4\u63A5\u7ED9\u667A\u80FD\u4F53" }), closeBtn]),
      el("p", { class: "m-handoff-tip", text: "\u9009\u62E9\u8981\u4EA4\u63A5\u7684\u76EE\u6807\uFF08\u540C\u4E00\u667A\u80FD\u4F53\u4E00\u6B21\u9009\u4E00\u4E2A\uFF0C\u6700\u591A 5 \u4E2A\uFF09\uFF0C\u56DE\u8F93\u5165\u6846\u5199\u4EFB\u52A1\u540E\u70B9\u300C\u6D3E\u53D1\u4EA4\u63A5\u300D\u3002" }),
      searchEl,
      statusEl,
      chipsHost,
      null
    ]);
    mask.append(card);
    document.body.append(mask);
    let data = { sessions: [], newOptions: [], a2aAgents: [] };
    let searchTimer2 = null;
    let activeType = "all";
    const agentCol = el("div", { class: "m-handoff-agent-col" });
    const sessionTitle = el("div", { class: "m-handoff-sec-title m-handoff-session-col-title" });
    const sessionCol = el("div", { class: "m-handoff-session-col" }, [sessionTitle, listHost]);
    const splitRow = el("div", { class: "m-handoff-split" }, [agentCol, sessionCol]);
    card.replaceChild(splitRow, card.children[card.children.length - 1]);
    const typeOf = (t) => t.kind === "a2a" ? "a2a" : String(t.agentType || (String(t.ref || "").startsWith("new:") ? String(t.ref).slice(4) : ""));
    const agentTypeLabel = (type) => type === "all" ? "\u5168\u90E8" : type === "a2a" ? "A2A" : type === "doubao" ? "\u8C46\u5305" : type === "ruyi" ? "\u5982\u610F" : type === "workbuddy" ? "WorkBuddy" : type === "codex" ? "Codex" : type;
    const renderAgents = () => {
      const draft = handoffDraftOf(sessionId);
      const groups = /* @__PURE__ */ new Map();
      const allItems = [...data.newOptions || [], ...data.sessions || [], ...data.a2aAgents || []];
      for (const t of allItems) {
        const k = typeOf(t);
        if (!k) continue;
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(t);
      }
      const keys = ["codex", "doubao", "ruyi", "workbuddy", ...[...groups.keys()].filter((k) => !["codex", "doubao", "ruyi", "workbuddy", "a2a"].includes(k))];
      if (groups.has("a2a")) keys.push("a2a");
      const items = [{ key: "all", label: "\u5168\u90E8", count: allItems.length, hasSel: draft.targets.length > 0 }].concat(keys.filter((k) => groups.has(k)).map((k) => ({
        key: k,
        label: agentTypeLabel(k),
        count: groups.get(k).length,
        hasSel: draft.targets.some((t) => typeOf(t) === k)
      })));
      agentCol.replaceChildren(...items.map((it) => el("button", {
        type: "button",
        class: "m-handoff-agent-item" + (activeType === it.key ? " is-active" : ""),
        "aria-pressed": activeType === it.key ? "true" : "false",
        onClick: () => {
          activeType = it.key;
          renderAgents();
          renderList();
        }
      }, [
        el("span", { class: "m-handoff-agent-name", text: it.label }),
        el("span", { class: "m-handoff-agent-meta" }, [
          it.hasSel ? el("span", { class: "m-handoff-agent-dot", text: "" }) : null,
          el("span", { class: "m-handoff-agent-count", text: String(it.count) })
        ])
      ])));
    };
    const renderChips = () => {
      const draft = handoffDraftOf(sessionId);
      chipsHost.replaceChildren(...draft.targets.length ? draft.targets.map((t) => el("span", { class: "m-handoff-chip" }, [
        document.createTextNode(t.label || t.ref || "\u76EE\u6807"),
        el("span", { class: "m-handoff-chip-x", text: "\xD7", onClick: () => {
          toggleHandoffTarget(sessionId, t);
          renderChips();
          renderAgents();
          renderList();
        } })
      ])) : [el("span", { class: "m-muted-small", text: "\u5C1A\u672A\u9009\u62E9\u76EE\u6807" })]);
    };
    const renderList = () => {
      const draft = handoffDraftOf(sessionId);
      const isSel = (t) => draft.targets.some((x) => x.kind === t.kind && x.ref === t.ref);
      const rows = [];
      const addSection = (title, items) => {
        if (!items.length) return;
        if (title) rows.push(el("div", { class: "m-handoff-sec-title", text: title }));
        for (const t of items) {
          rows.push(el("button", {
            type: "button",
            class: "m-handoff-option" + (isSel(t) ? " is-sel" : ""),
            "aria-pressed": isSel(t) ? "true" : "false",
            onClick: () => {
              toggleHandoffTarget(sessionId, t);
              renderChips();
              renderAgents();
              renderList();
            }
          }, [
            el("span", { class: "m-handoff-option-main" }, [
              el("span", { class: "m-handoff-option-title" }, [
                el("span", { html: t.agentType && t.kind !== "a2a" ? pillHtml(t.agentType) : '<span class="m-pill is-handoff">A2A</span>' }),
                el("span", { text: t.label || t.ref || "" })
              ]),
              t.subtitle ? el("span", { class: "m-handoff-option-sub", text: t.subtitle }) : null
            ]),
            el("span", { class: "m-handoff-option-check", text: isSel(t) ? "\u2713" : "" })
          ]));
        }
      };
      const byType = (t) => activeType === "all" || typeOf(t) === activeType;
      if (activeType === "all") {
        addSection("\u65B0\u5EFA\u4F1A\u8BDD", (data.newOptions || []).filter(byType));
        addSection("\u672C\u673A\u4F1A\u8BDD", (data.sessions || []).filter(byType));
        addSection("\u5916\u90E8 A2A \u667A\u80FD\u4F53", (data.a2aAgents || []).filter(byType));
        sessionTitle.textContent = "\u5168\u90E8\u4F1A\u8BDD";
      } else {
        sessionTitle.textContent = `${agentTypeLabel(activeType)} \xB7 \u4F1A\u8BDD\u4E0E\u65B0\u5EFA\u9879`;
        addSection("", [...data.newOptions || [], ...data.sessions || []].filter(byType));
        if (activeType === "a2a") addSection("", (data.a2aAgents || []).filter(byType));
      }
      listHost.replaceChildren(...rows.length ? rows : [el("p", { class: "m-sheet-status", text: "\u8BE5\u667A\u80FD\u4F53\u4E0B\u6682\u65E0\u5339\u914D\u7684\u4F1A\u8BDD\uFF0C\u53EF\u5207\u6362\u5DE6\u4FA7\u300C\u5168\u90E8\u300D" })]);
    };
    const load = async () => {
      statusEl.textContent = "\u6B63\u5728\u52A0\u8F7D\u4EA4\u63A5\u76EE\u6807\u2026";
      try {
        const q = searchEl.value.trim();
        data = await transport.call("mwAgentHandoffTargets", { sourceSessionId: sessionId, query: q });
        statusEl.textContent = "";
        renderList();
      } catch (err) {
        statusEl.textContent = err?.message || "\u52A0\u8F7D\u4EA4\u63A5\u76EE\u6807\u5931\u8D25";
      }
    };
    searchEl.addEventListener("input", () => {
      clearTimeout(searchTimer2);
      searchTimer2 = setTimeout(load, 220);
    });
    renderChips();
    renderAgents();
    load();
  }
  function fmtTime(ts) {
    if (!ts) return "";
    const d = new Date(Number(ts));
    if (Number.isNaN(d.getTime())) return "";
    const p = (n) => String(n).padStart(2, "0");
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  function fmtFullTime(ts) {
    const d = new Date(Number(ts || Date.now()));
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }
  function shortCwd(cwd) {
    if (!cwd) return "\u672A\u8BB0\u5F55\u76EE\u5F55";
    const parts = String(cwd).split("/").filter(Boolean);
    return parts.length ? parts.slice(-2).join("/") : cwd;
  }
  function pillHtml(type) {
    return `<span class="m-pill is-${TYPE_CLASS(type)}">${escapeHtml3(typeLabel(type))}</span>`;
  }
  function escapeHtml3(s) {
    return String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
  }
  function hashText(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }
  function parsePairFromText(input) {
    const text2 = String(input || "").trim();
    if (!text2) return null;
    try {
      const u = new URL(text2);
      const pair = u.searchParams.get("pair");
      if (pair) {
        const hostWs = u.searchParams.get("hostWs") || "";
        const isRelay = Boolean(hostWs) || u.protocol === "https:";
        return {
          pair,
          deviceId: u.searchParams.get("deviceId") || "",
          channel: isRelay ? "relay" : "lan",
          wsUrl: isRelay ? hostWs || `${u.protocol === "https:" ? "wss:" : "ws:"}//${u.host}/ws/mobile` : httpToWsBase(u.origin)
        };
      }
    } catch {
    }
    if (/^[A-Za-z0-9_-]{24,80}$/.test(text2)) {
      if (isNativeShell()) return null;
      const httpsPage = location.protocol === "https:";
      return {
        pair: text2,
        deviceId: new URLSearchParams(location.search).get("deviceId") || "",
        channel: httpsPage ? "relay" : "lan",
        wsUrl: httpsPage ? defaultRelayWsFromLocation() : httpToWsBase(location.origin)
      };
    }
    return null;
  }
  function bootConnection() {
    const qs = new URLSearchParams(location.search);
    const urlPair = qs.get("pair") || "";
    if (urlPair) {
      const cfg = {
        channel: qs.get("hostWs") || location.protocol === "https:" ? "relay" : "lan",
        wsUrl: qs.get("hostWs") || (location.protocol === "https:" ? defaultRelayWsFromLocation() : httpToWsBase(location.origin)),
        deviceId: qs.get("deviceId") || ""
      };
      currentWsUrl = cfg.wsUrl;
      currentChannel = cfg.channel;
      state.channel = cfg.channel;
      transport = createTransport();
      transport.configure(cfg);
      transport.connect({ pairCode: urlPair }).catch((err) => {
        bootPairInput = urlPair;
        state.pairingUrlError = err.message || "\u914D\u5BF9\u5931\u8D25\uFF0C\u8BF7\u91CD\u65B0\u5728\u7535\u8111\u7AEF\u751F\u6210\u4E8C\u7EF4\u7801";
        renderAuthScreen();
      });
      return;
    }
    if (!saved?.token) {
      renderAuthScreen();
      return;
    }
    currentChannel = saved.channel || (location.protocol === "https:" ? "relay" : "lan");
    currentWsUrl = saved.wsUrl || (currentChannel === "relay" ? defaultRelayWsFromLocation() : httpToWsBase(location.origin));
    state.channel = currentChannel;
    transport = createTransport();
    transport.configure({ channel: currentChannel, wsUrl: currentWsUrl, deviceId: saved.deviceId || "" }, { token: saved.token, lastSeq: null });
    transport.connect({ token: saved.token }).catch(() => {
    });
  }
  function createTransport() {
    const t = new MobileTransport({
      onState(info) {
        const prev = state.conn;
        if (info.state === "paired") {
          saved = {
            token: info.token,
            deviceId: info.deviceId,
            mobileDeviceId: info.mobileDeviceId,
            deviceName: info.deviceName || info.name || "\u624B\u673A",
            channel: info.channel || currentChannel,
            wsUrl: currentWsUrl
          };
          state.channel = saved.channel;
          persistSaved();
          try {
            history.replaceState({}, "", location.pathname);
          } catch {
          }
          return;
        }
        if (info.state === "online") {
          state.conn = "online";
          state.connMsg = "";
          state.channel = info.channel || currentChannel;
          draw();
          if (prev !== "online" && state.list !== null) reloadAll();
          else if (prev !== "online") bootData();
          return;
        }
        if (info.state === "auth-error") {
          state.conn = "auth-error";
          state.connMsg = info.error || "\u8BA4\u8BC1\u5931\u8D25";
          saved = null;
          persistSaved();
          state.list = null;
          state.detail = null;
          renderAuthScreen(info.error || "\u624B\u673A\u6388\u6743\u5DF2\u5931\u6548\uFF0C\u8BF7\u91CD\u65B0\u626B\u7801\u914D\u5BF9");
          return;
        }
        if (info.state === "host-offline") {
          state.conn = "host-offline";
          state.connMsg = info.error || "\u684C\u9762\u7AEF\u4E0D\u5728\u7EBF";
        } else if (info.state === "reconnecting") {
          state.conn = "reconnecting";
          state.connMsg = "\u4E0E\u684C\u9762\u7AEF\u7684\u8FDE\u63A5\u5DF2\u65AD\u5F00\uFF0C\u6B63\u5728\u81EA\u52A8\u91CD\u8FDE\u2026";
        } else if (info.state === "connecting") {
          state.conn = "connecting";
          state.connMsg = "\u6B63\u5728\u8FDE\u63A5\u684C\u9762\u7AEF\u2026";
        }
        drawBanner();
      },
      onEvent() {
        if (pushTimer) return;
        pushTimer = setTimeout(() => {
          pushTimer = null;
          if (state.conn !== "online") return;
          refreshListQuiet();
          if (state.screen === "detail" && state.detailId) refreshDetailQuiet();
          if (state.tab === "notices" || state.screen === "notices") refreshNoticesQuiet();
        }, 180);
      },
      onResync() {
        lastListHash = "";
        lastMsgHash = "";
        reloadAll();
      }
    });
    return t;
  }
  async function bootData() {
    if (!state.list) applyCachedListAsync({ redraw: true });
    if (state.conn !== "online" || !transport?.connected) return;
    try {
      await refreshList();
      state.notices = await transport.call("mwNoticeSummary");
      if (state.screen === "detail" && state.detailId) await openDetail(state.detailId);
      else draw();
    } catch (err) {
      toast(err.message || "\u52A0\u8F7D\u5931\u8D25");
      draw();
    }
  }
  function reloadAll() {
    if (state.conn !== "online") return;
    refreshListQuiet();
    if (state.screen === "detail" && state.detailId) refreshDetailQuiet();
    if (state.tab === "notices") refreshNoticesQuiet();
  }
  function listFilterKey() {
    return `${state.agentType}|${state.query}|${state.unreadOnly}|${state.pinnedOnly}`;
  }
  function noteSeenTypes(res) {
    for (const s of res?.sessions || []) state.seenTypes.add(s.agent_type || "codex");
  }
  async function refreshList() {
    const key = listFilterKey();
    const params = {
      query: state.query,
      agentType: state.agentType,
      pinnedOnly: state.pinnedOnly,
      unreadOnly: state.unreadOnly
    };
    const res = await transport.call("mwAgentSessions", params);
    noteSeenTypes(res);
    listMemCache.set(key, res);
    if (listMemCache.size > 24) listMemCache.delete(listMemCache.keys().next().value);
    cacheSet(`list:${key}`, { sessions: res.sessions || [], unreadSummary: res.unreadSummary || {}, enabled: res.enabled !== false }, { debounceMs: 400 });
    freshListKeys.add(key);
    if (listFilterKey() === key) {
      state.list = res;
      state.listFilterKey = key;
    }
    return res;
  }
  function applyCachedListSync() {
    const key = listFilterKey();
    const mem2 = listMemCache.get(key);
    if (mem2) {
      state.list = mem2;
      state.listFilterKey = key;
      noteSeenTypes(mem2);
      return true;
    }
    return false;
  }
  function applyCachedListAsync({ redraw = false } = {}) {
    const key = listFilterKey();
    if (freshListKeys.has(key)) return;
    cacheGet(`list:${key}`).then((cached) => {
      if (!cached || !Array.isArray(cached.sessions)) return;
      if (listFilterKey() !== key || freshListKeys.has(key) || listMemCache.has(key)) return;
      listMemCache.set(key, cached);
      state.list = cached;
      state.listFilterKey = key;
      noteSeenTypes(cached);
      if (redraw && state.screen !== "detail" && state.tab === "sessions" && !document.querySelector(".m-search-input:focus")) draw();
    }).catch(() => {
    });
  }
  async function refreshListQuiet() {
    try {
      const before = JSON.stringify(state.list);
      await refreshList();
      if (JSON.stringify(state.list) !== before) draw();
    } catch {
    }
  }
  function scheduleDetailCachePersist(detail) {
    if (!detail?.session) return;
    detailMemCache.set(detail.session.id, detail);
    clearTimeout(detailCacheWriteTimer);
    detailCacheWriteTimer = setTimeout(() => {
      cacheSet(`detail:${detail.session.id}`, { session: detail.session, messages: detail.messages }, { debounceMs: 100 });
    }, 380);
  }
  async function fetchDetailIncremental({ forceFull = false, scrollBottom = false } = {}) {
    const id = state.detailId;
    if (!id) return null;
    const cur = state.detail?.session?.id === id ? state.detail : detailMemCache.get(id);
    const fromSeq = forceFull ? 0 : nextFromSeq(cur?.messages || []);
    const params = fromSeq > 0 ? { id, fromSeq } : { id };
    const res = await transport.call("mwAgentSession", params);
    if (state.detailId !== id || state.screen !== "detail") return null;
    let merged = mergeDetailPayload(cur, res, fromSeq);
    state.detail = merged.detail;
    scheduleDetailCachePersist(state.detail);
    if (merged.needsFullReload && fromSeq > 0) {
      try {
        const fullRes = await transport.call("mwAgentSession", { id });
        if (state.detailId !== id || state.screen !== "detail") return null;
        merged = mergeDetailPayload(state.detail, fullRes, 0);
        state.detail = merged.detail;
        scheduleDetailCachePersist(state.detail);
      } catch {
      }
    }
    const prevBody = "";
    drawDetailMessages(true, scrollBottom);
    drawDetailHead();
    updateBackBottomBtn();
    return state.detail;
  }
  async function refreshDetailQuiet() {
    if (!state.detailId || state.loadingDetail || detailFetchInFlight || document.hidden) return;
    const id = state.detailId;
    detailFetchInFlight = true;
    try {
      const prevSig = lastMsgHash;
      const prevBodies = state.detail?.messages?.map((m) => `${m.seq}:${m.body}`).join("|") || "";
      await fetchDetailIncremental();
      const nextBodies = state.detail?.messages?.map((m) => `${m.seq}:${m.body}`).join("|") || "";
      if (prevBodies === nextBodies && prevSig === lastMsgHash) return;
    } catch {
    } finally {
      detailFetchInFlight = false;
      if (detailFetchQueued) {
        const q = detailFetchQueued;
        detailFetchQueued = null;
        setTimeout(() => refreshDetailQuiet().catch(() => {
        }), 0);
        void q;
      }
    }
  }
  async function refreshNoticesQuiet() {
    try {
      state.notices = await transport.call("mwNotices", { limit: 50 });
      draw();
    } catch {
    }
  }
  function isTurnRunning() {
    return Boolean(state.detail?.messages?.some((m) => m.kind === "progress" && m.meta?.status === "running"));
  }
  async function openDetail(id) {
    state.screen = "detail";
    state.detailId = id;
    state.detail = null;
    detailNewBelow = 0;
    state.draft = state.draftById[id] || "";
    lastMsgHash = "";
    draw();
    let cached = detailMemCache.get(id) || null;
    if (!cached) cached = await cacheGet(`detail:${id}`).catch(() => null);
    const hasCache = Boolean(cached?.messages?.length && state.detailId === id && state.screen === "detail");
    if (hasCache && state.detailId === id) {
      state.detail = { ...cached, messages: cached.messages.slice() };
      draw();
      toastQuietStatus("\u5DF2\u663E\u793A\u672C\u5730\u7F13\u5B58\uFF0C\u540C\u6B65\u6700\u65B0\u4E2D\u2026");
    }
    const reqFromSeq = hasCache && state.detail ? nextFromSeq(state.detail.messages) : 0;
    try {
      let data = await transport.call("mwAgentSession", reqFromSeq > 0 ? { id, fromSeq: reqFromSeq } : { id });
      if (state.detailId !== id || state.screen !== "detail") return;
      if (hasCache && state.detail) {
        const m = mergeDetailPayload(state.detail, data, reqFromSeq);
        data = m.detail;
        if (m.needsFullReload) {
          try {
            data = await transport.call("mwAgentSession", { id });
          } catch {
          }
        }
      }
      if (data?.session?.agent_type === "doubao" && (data.messages || []).length === 0 && !hasCache) {
        try {
          data = await transport.call("mwAgentSessionOpen", { id });
        } catch {
        }
      }
      if (state.detailId !== id || state.screen !== "detail") return;
      state.detail = data;
      scheduleDetailCachePersist(data);
      try {
        await transport.call("mwAgentSessionMarkRead", { id });
      } catch {
      }
      draw();
      refreshListQuiet();
    } catch (err) {
      if (hasCache && state.detailId === id && state.screen === "detail") {
        toastQuietStatus("\u7F51\u7EDC\u6682\u4E0D\u53EF\u7528 \xB7 \u6B63\u5728\u5C55\u793A\u672C\u5730\u7F13\u5B58");
        return;
      }
      toast(err.message || "\u6253\u5F00\u4F1A\u8BDD\u5931\u8D25");
      state.screen = "sessions";
      state.detailId = "";
      draw();
    }
  }
  function toastQuietStatus(text2) {
    if (!voiceStatusAllowed()) return;
    const bar = document.querySelector(".m-model-bar-hint");
    if (bar) bar.textContent = text2;
  }
  function voiceStatusAllowed() {
    return true;
  }
  function renderAuthScreen(errorMsg = "") {
    clearInterval(pollTimer);
    clearInterval(liveTimer);
    app.replaceChildren(
      el("div", { class: "m-auth-page" }, [
        el("div", { class: "m-auth-card" }, [
          el("div", { class: "m-auth-logo", text: "C" }),
          el("h1", { text: "\u8FDE\u63A5\u4F60\u7684 Compere" }),
          el("p", { class: "m-muted", text: "\u626B\u7801\u6216\u5728\u7535\u8111\u7AEF\u300C\u624B\u673A\u63A5\u5165\u300D\u5F39\u7A97\u590D\u5236\u914D\u5BF9\u94FE\u63A5\u7C98\u8D34\u5230\u8FD9\u91CC\u3002" }),
          errorMsg ? el("p", { class: "m-error-box", text: errorMsg, role: "alert" }) : null,
          el("input", {
            id: "mPairInput",
            class: "m-input",
            type: "text",
            placeholder: isNativeShell() ? "\u7C98\u8D34\u5B8C\u6574\u914D\u5BF9\u94FE\u63A5\uFF08https://\u2026 \u6216 http://\u2026\uFF09" : "\u7C98\u8D34\u914D\u5BF9\u94FE\u63A5\u6216\u914D\u5BF9\u7801",
            value: bootPairInput,
            autocapitalize: "off",
            autocomplete: "off"
          }),
          el("button", {
            class: "m-btn-primary m-btn-block",
            type: "button",
            text: "\u914D\u5BF9\u5E76\u8FDE\u63A5",
            onClick: () => {
              const input = document.getElementById("mPairInput").value;
              bootPairInput = input;
              const cfg = parsePairFromText(input);
              if (!cfg) {
                state.pairingUrlError = isNativeShell() ? "\u539F\u751F App \u5185\u8BF7\u7C98\u8D34\u5B8C\u6574\u914D\u5BF9\u94FE\u63A5\uFF08\u7535\u8111\u7AEF\u300C\u624B\u673A\u63A5\u5165\u300D\u5F39\u7A97\u53EF\u4E00\u952E\u590D\u5236\u516C\u7F51\u6216\u5C40\u57DF\u7F51\u94FE\u63A5\uFF09" : "\u8BF7\u8F93\u5165\u6709\u6548\u7684\u914D\u5BF9\u94FE\u63A5\u6216\u914D\u5BF9\u7801";
                renderAuthScreen(state.pairingUrlError);
                return;
              }
              currentWsUrl = cfg.wsUrl;
              currentChannel = cfg.channel;
              state.channel = cfg.channel;
              transport?.disconnect();
              transport = createTransport();
              transport.configure(cfg, { deviceId: cfg.deviceId });
              transport.connect({ pairCode: cfg.pair }).catch((err) => {
                renderAuthScreen(err.message || "\u914D\u5BF9\u5931\u8D25");
              });
            }
          }),
          el("p", {
            class: "m-hint",
            text: isNativeShell() ? "\u63D0\u793A\uFF1A\u63A8\u8350\u7C98\u8D34\u516C\u7F51\u914D\u5BF9\u94FE\u63A5\uFF08\u53EF\u5728\u4E0D\u540C Wi-Fi / 4G / 5G \u4E0B\u8FDE\u63A5\uFF09\uFF1B\u4E0E\u7535\u8111\u540C\u4E00\u5C40\u57DF\u7F51\u65F6\u4E5F\u53EF\u7C98\u8D34\u5C40\u57DF\u7F51\u94FE\u63A5\u3002" : "\u63D0\u793A\uFF1A\u7528\u624B\u673A\u7CFB\u7EDF\u76F8\u673A\u76F4\u63A5\u626B\u684C\u9762\u7AEF\u4E8C\u7EF4\u7801\u5373\u53EF\u81EA\u52A8\u6253\u5F00\u5E76\u914D\u5BF9\u3002"
          })
        ])
      ])
    );
  }
  function drawBanner() {
    const banner = document.getElementById("mBanner");
    if (!banner) return;
    banner.hidden = state.conn === "online" || state.conn === "booting";
    if (!banner.hidden) {
      banner.querySelector(".m-banner-text").textContent = state.connMsg || "\u6B63\u5728\u91CD\u8FDE\u684C\u9762\u7AEF\u2026";
    }
  }
  var svgWrap = (inner) => `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
  var TAB_ICONS = {
    sessions: svgWrap('<path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5c-1.4 0-2.8-.3-4-.9L3 20.5l1.4-5.5A8.5 8.5 0 1 1 21 11.5z"/>'),
    notices: svgWrap('<path d="M18 8a6 6 0 0 0-12 0c0 7-3 8-3 8h18s-3-1-3-8"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/>'),
    me: svgWrap('<circle cx="12" cy="8" r="4"/><path d="M5 21a7 7 0 0 1 14 0"/>'),
    board: svgWrap('<rect x="3" y="4" width="5" height="16" rx="1.4"/><rect x="9.5" y="4" width="5" height="10" rx="1.4"/><rect x="16" y="4" width="5" height="6" rx="1.4"/>')
  };
  var PIN_ICON_SVG = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"/><path d="M9 3.5h6l-1.2 6.5 3.7 2.5H6.5l3.7-2.5L9 3.5z"/></svg>';
  function topbar({ title, back = false, actions = [] }) {
    const dotClass = state.conn === "online" ? "is-online" : state.conn === "connecting" || state.conn === "reconnecting" ? "is-busy" : "is-offline";
    const titleEl = el("h1", { class: "m-topbar-title", text: title });
    if (back) {
      let pressTimer = null;
      const begin = (event) => {
        event?.preventDefault?.();
        beginRenameSession();
      };
      titleEl.addEventListener("dblclick", begin);
      titleEl.addEventListener("touchstart", () => {
        pressTimer = setTimeout(() => {
          pressTimer = null;
          begin();
        }, 520);
      }, { passive: true });
      const cancelPress = () => {
        if (pressTimer) {
          clearTimeout(pressTimer);
          pressTimer = null;
        }
      };
      titleEl.addEventListener("touchend", cancelPress);
      titleEl.addEventListener("touchmove", cancelPress);
      titleEl.addEventListener("touchcancel", cancelPress);
      titleEl.title = "\u53CC\u51FB\u6216\u957F\u6309\u53EF\u91CD\u547D\u540D\u4F1A\u8BDD";
    }
    return el("header", { class: "m-topbar" }, [
      back ? el("button", { class: "m-back-btn", type: "button", "aria-label": "\u8FD4\u56DE\u4F1A\u8BDD\u5217\u8868", text: "\u2039", onClick: backToList }) : null,
      el("div", { class: "m-topbar-title-wrap" }, [
        !back ? el("img", { class: "m-brand-logo", src: BRAND_LOGO, alt: "" }) : null,
        el("span", { class: "m-status-dot " + dotClass, title: state.conn === "online" ? "\u5DF2\u8FDE\u63A5" : "\u672A\u8FDE\u63A5" }),
        titleEl
      ]),
      el("div", { class: "m-topbar-actions" }, actions)
    ]);
  }
  function tabbar() {
    const unread = state.list?.unreadSummary?.unreadMessages || 0;
    const noticeUnread = Number(state.notices?.unread) || 0;
    const badge = (n) => n > 0 ? el("span", { class: "m-tab-badge", text: n > 99 ? "99+" : String(n) }) : null;
    const item = (key, icon, label, b) => el("button", {
      type: "button",
      class: "m-tab-item" + (state.tab === key && state.screen !== "detail" ? " is-active" : ""),
      onClick: () => {
        state.tab = key;
        state.screen = key;
        state.detailId = "";
        state.detail = null;
        if (key === "notices" && !state.notices?.rows) refreshNoticesQuiet();
        else draw();
        if (key === "notices") refreshNoticesQuiet();
        if (key === "board" && !state.board) loadBoard();
      }
    }, [el("span", { class: "m-tab-icon", html: TAB_ICONS[icon] || "" }), el("span", { text: label }), b]);
    return el("nav", { class: "m-tabbar", "aria-label": "\u79FB\u52A8\u7AEF\u4E3B\u5BFC\u822A" }, [
      item("sessions", "sessions", "\u4F1A\u8BDD", badge(unread)),
      item("notices", "notices", "\u901A\u77E5", badge(noticeUnread)),
      item("board", "board", "\u8FDB\u5C55", null),
      item("me", "me", "\u6211\u7684", null)
    ]);
  }
  function drawToast() {
    let node = document.getElementById("mToast");
    if (!state.toast) {
      node?.remove();
      return;
    }
    if (!node) {
      node = el("div", { id: "mToast", class: "m-toast", role: "status" });
      document.body.append(node);
    }
    node.textContent = state.toast;
  }
  function draw() {
    drawToast();
    if (state.conn === "online" && !state.list && state.screen !== "notices" && state.screen !== "me") {
      app.replaceChildren(el("div", { class: "m-loading", text: "\u6B63\u5728\u52A0\u8F7D\u4F1A\u8BDD\u2026" }));
      bootData();
      return;
    }
    if (state.screen === "detail") {
      drawDetail();
      return;
    }
    if (state.tab === "notices" || state.screen === "notices") {
      drawNotices();
      return;
    }
    if (state.tab === "board" || state.screen === "board") {
      drawBoard();
      return;
    }
    if (state.tab === "me" || state.screen === "me") {
      drawMe();
      return;
    }
    drawSessions();
  }
  function openNewSessionDialog() {
    const overlay = el("div", { class: "m-modal-mask", style: "position:fixed;inset:0;background:rgba(15,23,42,.45);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px" });
    const typeSel = el("select", { style: "width:100%;padding:9px 10px;border-radius:8px;border:1px solid #cbd5e1;margin-bottom:10px;font-size:14px" }, [
      el("option", { value: "codex", text: "Codex" }),
      el("option", { value: "doubao", text: "\u8C46\u5305" }),
      el("option", { value: "ruyi", text: "\u5982\u610F" })
    ]);
    const titleInput = el("input", { type: "text", placeholder: "\u4F1A\u8BDD\u540D\u79F0\uFF08\u53EF\u9009\uFF09", style: "width:100%;box-sizing:border-box;padding:9px 10px;border-radius:8px;border:1px solid #cbd5e1;margin-bottom:10px;font-size:14px" });
    const cwdInput = el("input", { type: "text", placeholder: "\u5DE5\u4F5C\u76EE\u5F55\uFF08\u53EF\u586B\u7535\u8111\u76EE\u5F55\u8DEF\u5F84\uFF0C\u65B0\u8DEF\u5F84\u4F1A\u81EA\u52A8\u521B\u5EFA\uFF09", style: "width:100%;box-sizing:border-box;padding:9px 10px;border-radius:8px;border:1px solid #cbd5e1;margin-bottom:8px;font-size:14px" });
    const cwdRecentSel = el("select", { style: "width:100%;padding:7px 9px;border-radius:8px;border:1px solid #cbd5e1;margin-bottom:12px;font-size:12.5px;display:none" }, [el("option", { value: "", text: "\u70B9\u9009\u6700\u8FD1\u4F7F\u7528\u7684\u7535\u8111\u76EE\u5F55\u2026" })]);
    cwdRecentSel.onchange = () => {
      if (cwdRecentSel.value) cwdInput.value = cwdRecentSel.value;
    };
    transport.call("mwAgentBrowseWorkdir", {}).then((info) => {
      if (info?.defaultDir && !cwdInput.value) cwdInput.value = info.defaultDir;
      for (const dir of info?.recents || []) {
        cwdRecentSel.appendChild(el("option", { value: dir, text: "\u5E38\u7528\uFF1A" + dir }));
      }
      if ((info?.recents || []).length) cwdRecentSel.style.display = "block";
    }).catch(() => {
    });
    const createBtn = el("button", { class: "m-btn-primary", type: "button", text: "\u521B\u5EFA\u5E76\u8FDB\u5165" });
    const cancelBtn = el("button", { class: "m-btn-small", type: "button", text: "\u53D6\u6D88", onClick: () => overlay.remove() });
    createBtn.onclick = async () => {
      createBtn.disabled = true;
      createBtn.textContent = "\u521B\u5EFA\u4E2D\u2026";
      try {
        const res = await transport.call("mwAgentSessionCreate", { agentType: typeSel.value, title: titleInput.value.trim(), workdir: cwdInput.value.trim() });
        const sess = res?.session;
        if (!sess?.id) throw new Error("\u521B\u5EFA\u5931\u8D25\uFF1A\u672A\u8FD4\u56DE\u4F1A\u8BDD");
        overlay.remove();
        await refreshList().catch(() => {
        });
        await openDetail(sess.id);
        toast("\u4F1A\u8BDD\u5DF2\u521B\u5EFA\uFF0C\u53D1\u9001\u7B2C\u4E00\u6761\u6D88\u606F\u5F00\u59CB\u5BF9\u8BDD");
      } catch (err) {
        createBtn.disabled = false;
        createBtn.textContent = "\u521B\u5EFA\u5E76\u8FDB\u5165";
        toast(err?.message || "\u521B\u5EFA\u5931\u8D25");
      }
    };
    overlay.appendChild(el("div", { style: "background:#fff;color:#0f172a;border-radius:14px;padding:18px;width:100%;max-width:360px" }, [
      el("h3", { text: "\u65B0\u5EFA\u667A\u80FD\u4F53\u4F1A\u8BDD", style: "margin:0 0 14px;font-size:16px" }),
      typeSel,
      titleInput,
      cwdInput,
      cwdRecentSel,
      el("p", { text: "WorkBuddy \u6682\u4E0D\u652F\u6301\u65B0\u5EFA\u76F4\u804A\uFF0C\u4EC5\u652F\u6301\u540C\u6B65\u67E5\u770B\u5386\u53F2\u3002", style: "font-size:12px;color:#64748b;margin:0 0 12px" }),
      el("div", { style: "display:flex;justify-content:flex-end;gap:10px" }, [cancelBtn, createBtn])
    ]));
    document.body.appendChild(overlay);
  }
  function drawSessions() {
    const s = state.list || { sessions: [], unreadSummary: {}, enabled: false };
    const types = ["all", "codex", "doubao", "workbuddy", "ruyi", ...[...state.seenTypes].filter((t) => !["codex", "doubao", "workbuddy", "ruyi"].includes(t))];
    const syncActions = [
      el("button", {
        class: "m-btn-small",
        type: "button",
        text: "\uFF0B \u65B0\u5EFA",
        onClick: openNewSessionDialog
      }),
      el("button", {
        class: "m-btn-small",
        type: "button",
        disabled: state.syncing,
        text: state.syncing ? "\u540C\u6B65\u4E2D\u2026" : "\u7ACB\u5373\u540C\u6B65",
        onClick: doSyncNow
      })
    ];
    const searchInput = el("input", {
      class: "m-search-input",
      type: "search",
      placeholder: "\u641C\u7D22\u6807\u9898\u3001\u76EE\u5F55\u6216\u6D88\u606F\u2026",
      value: state.query,
      oninput: (e) => {
        state.query = e.target.value;
        clearTimeout(searchTimer);
        searchTimer = setTimeout(async () => {
          const pos = e.target.value.length;
          try {
            await refreshList();
            drawSessionsKeepFocus(searchInput, pos);
          } catch (err) {
            toast(err.message);
          }
        }, 250);
      }
    });
    const showAllList = !!String(state.query || "").trim() || !!state.unreadOnly;
    const listLimit = state.listLimit || 30;
    const visibleSessions = showAllList || listLimit >= s.sessions.length ? s.sessions : s.sessions.slice(0, listLimit);
    const hiddenCount = s.sessions.length - visibleSessions.length;
    const loadMoreBtn = hiddenCount > 0 ? el("button", {
      type: "button",
      class: "m-btn-secondary m-load-more-btn",
      style: "margin:10px 14px;width:calc(100% - 28px);",
      text: `\u52A0\u8F7D\u66F4\u65E9\u4F1A\u8BDD\uFF08\u8FD8\u6709 ${hiddenCount} \u4E2A\u5DF2\u7F13\u5B58\u672C\u5730\uFF0C\u518D\u663E\u793A 30 \u4E2A\uFF09`,
      onClick: (ev) => {
        const next = s.sessions.slice(state.listLimit || 30, (state.listLimit || 30) + 30);
        state.listLimit = (state.listLimit || 30) + 30;
        for (const item of next) listWrap.appendChild(sessionRow(item));
        const left = s.sessions.length - (state.listLimit || 30);
        if (left > 0) ev.currentTarget.textContent = `\u52A0\u8F7D\u66F4\u65E9\u4F1A\u8BDD\uFF08\u8FD8\u6709 ${left} \u4E2A\u5DF2\u7F13\u5B58\u672C\u5730\uFF0C\u518D\u663E\u793A 30 \u4E2A\uFF09`;
        else ev.currentTarget.remove();
      }
    }) : null;
    const listWrap = el("div", { id: "mSessionList", class: "m-session-list" }, s.sessions.length ? [...visibleSessions.map(sessionRow), ...loadMoreBtn ? [loadMoreBtn] : []] : [
      el("div", { class: "m-empty" }, [
        el("p", { text: s.enabled ? "\u6CA1\u6709\u5339\u914D\u7684\u4F1A\u8BDD" : "Codex \u4F1A\u8BDD\u540C\u6B65\u5C1A\u672A\u5F00\u542F" }),
        !s.enabled ? el("button", { class: "m-btn-primary", type: "button", text: "\u5F00\u542F\u540C\u6B65", onClick: async () => {
          try {
            await transport.call("mwAgentSessionsToggle", { enabled: true });
            await doSyncNow();
          } catch (err) {
            toast(err.message);
          }
        } }) : null
      ])
    ]);
    const page = el("div", { class: "m-page" }, [
      topbar({ title: "\u4F1A\u8BDD", actions: syncActions }),
      el("div", { id: "mBanner", class: "m-banner", hidden: state.conn === "online" }, [
        el("span", { class: "m-banner-text" }),
        el("button", { type: "button", text: "\u91CD\u8FDE", onClick: reconnectNow })
      ]),
      el("div", { class: "m-filter-head" }, [
        el("div", { class: "m-type-tabs", id: "mTypeTabs", role: "tablist" }, [
          el("div", { class: "m-type-indicator", id: "mTypeIndicator", "aria-hidden": "true" }),
          ...types.map((t) => el("button", {
            type: "button",
            role: "tab",
            "aria-selected": String(state.agentType === t),
            class: "m-type-tab" + (state.agentType === t ? " is-active" : ""),
            text: t === "all" ? "\u5168\u90E8" : typeLabel(t),
            onClick: () => {
              const curIdx = Math.max(0, types.indexOf(state.agentType));
              const nextIdx = types.indexOf(t);
              changeTypeTab(t, nextIdx > curIdx ? 1 : nextIdx < curIdx ? -1 : 0, types);
            }
          }))
        ]),
        el("div", { class: "m-filter-row" }, [
          searchInput,
          el("label", { class: "m-check-label" }, [
            el("input", { type: "checkbox", checked: state.unreadOnly, onchange: async (e) => {
              state.unreadOnly = e.target.checked;
              try {
                await refreshList();
                draw();
              } catch {
              }
            } }),
            "\u672A\u8BFB"
          ]),
          el("label", { class: "m-check-label" }, [
            el("input", { type: "checkbox", checked: state.pinnedOnly, onchange: async (e) => {
              state.pinnedOnly = e.target.checked;
              try {
                await refreshList();
                draw();
              } catch {
              }
            } }),
            "\u7F6E\u9876"
          ])
        ]),
        el("div", { class: "m-filter-meta" }, [
          el("span", { class: "m-muted-small", text: `\u4F1A\u8BDD ${s.sessions?.length ?? 0} \xB7 \u672A\u8BFB ${s.unreadSummary?.unreadMessages || 0}` }),
          s.unreadSummary?.unreadMessages > 0 ? el("button", { class: "m-link-btn", type: "button", text: "\u5168\u90E8\u5DF2\u8BFB", onClick: async () => {
            try {
              await transport.call("mwAgentSessionMarkRead", { all: true });
              await refreshList();
              draw();
            } catch (err) {
              toast(err.message);
            }
          } }) : null
        ])
      ]),
      (() => {
        let sx = 0, sy = 0, tracking = false, horiz = false, lastX = 0, lastT = 0, vx = 0, startIndicator = null;
        const resetPanel = (node, back = true) => {
          node.style.transition = "transform 210ms cubic-bezier(.2,0,0,1), opacity 210ms cubic-bezier(.2,0,0,1)";
          node.style.transform = "translate3d(0,0,0)";
          node.style.opacity = "1";
          setTimeout(() => {
            node.style.transition = "";
          }, 230);
          if (back) positionIndicatorAtFraction(Math.max(0, types.indexOf(state.agentType)));
        };
        return el("main", {
          class: "m-scroll-body m-sessions-scroll",
          ontouchstart: (e) => {
            const t = e.touches[0];
            if (!t || e.touches.length > 1) {
              tracking = false;
              return;
            }
            sx = lastX = t.clientX;
            sy = t.clientY;
            tracking = true;
            horiz = false;
            lastT = Date.now();
            vx = 0;
            startIndicator = readIndicatorBox();
            positionIndicatorAtFraction(Math.max(0, types.indexOf(state.agentType)));
          },
          ontouchmove: (e) => {
            if (!tracking) return;
            const t = e.touches[0];
            if (!t) return;
            const dx = t.clientX - sx, dy = t.clientY - sy;
            if (!horiz) {
              if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
                tracking = false;
                return;
              }
              if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.2) horiz = true;
              else return;
            }
            const now = Date.now();
            const dt = Math.max(1, now - lastT);
            vx = (t.clientX - lastX) / dt * 1e3;
            lastX = t.clientX;
            lastT = now;
            const w = e.currentTarget.clientWidth || 360;
            const cur = Math.max(0, types.indexOf(state.agentType));
            const damped = rubberBandDx(dx, w, cur === 0, cur === types.length - 1);
            e.currentTarget.style.transition = "none";
            e.currentTarget.style.transform = `translate3d(${damped.toFixed(1)}px,0,0)`;
            e.currentTarget.style.opacity = String(1 - 0.16 * Math.min(1, Math.abs(damped) / w));
            positionIndicatorAtFraction(indicatorProgressForDrag(cur, types.length, dx, w), true);
          },
          ontouchend: (e) => {
            if (!tracking) return;
            tracking = false;
            const node = e.currentTarget;
            const t = e.changedTouches[0];
            const dx = (t?.clientX ?? lastX) - sx;
            const w = node.clientWidth || 360;
            const cur = Math.max(0, types.indexOf(state.agentType));
            const target = horiz ? swipeTargetIndex(cur, types.length, dx, vx, w) : cur;
            horiz = false;
            if (target !== cur) {
              const dir = target > cur ? 1 : -1;
              node.style.transition = "transform 110ms cubic-bezier(.4,0,1,1), opacity 110ms";
              node.style.transform = `translate3d(${-dir * w * 0.2}px,0,0)`;
              node.style.opacity = "0.4";
              setTimeout(() => changeTypeTab(types[target], dir, types), 105);
            } else {
              resetPanel(node, true);
            }
          },
          ontouchcancel: (e) => {
            tracking = false;
            horiz = false;
            resetPanel(e.currentTarget, true);
          }
        }, [listWrap]);
      })(),
      tabbar()
    ]);
    app.replaceChildren(page);
    placeTypeIndicatorAfterDraw();
    drawBanner();
  }
  function drawSessionsKeepFocus(inputEl, cursorPos) {
    drawSessions();
    const next = document.querySelector(".m-search-input");
    if (next) {
      next.focus();
      try {
        next.setSelectionRange(cursorPos, cursorPos);
      } catch {
      }
    }
  }
  function sessionRow(sess) {
    const lastBody = sess.snippet || shortCwd(sess.cwd);
    const logoUrl = agentLogoDataUrl(sess.agent_type);
    return el("button", {
      type: "button",
      class: "m-session-row" + (state.detailId === sess.id ? " is-current" : ""),
      onClick: () => openDetail(sess.id)
    }, [
      el("span", { class: "m-row-avatar", "aria-hidden": "true" }, [
        logoUrl ? el("img", { class: "m-row-logo", src: logoUrl, alt: "" }) : el("span", { class: "m-row-logo-letter", text: typeLabel(sess.agent_type).slice(0, 1) })
      ]),
      el("div", { class: "m-row-body" }, [
        el("div", { class: "m-session-row-top" }, [
          el("span", { class: "m-session-title", text: sess.title || "\u672A\u547D\u540D\u4F1A\u8BDD" }),
          sess.pinned ? el("span", { class: "m-pin-mark", html: PIN_ICON_SVG, title: "\u5DF2\u7F6E\u9876" }) : null,
          sess.unread > 0 ? el("span", { class: "m-unread-badge", text: sess.unread > 99 ? "99+" : String(sess.unread) }) : null
        ]),
        el("div", { class: "m-session-row-sub", text: lastBody }),
        el("div", { class: "m-session-row-meta", text: `${sess.message_count || 0} \u6761 \xB7 ${fmtTime(sess.updated_at)}` })
      ])
    ]);
  }
  async function doSyncNow() {
    if (state.syncing) return;
    state.syncing = true;
    draw();
    try {
      await transport.call("mwAgentSessionsSync");
      await refreshList();
      toast("\u4F1A\u8BDD\u5217\u8868\u5DF2\u540C\u6B65");
    } catch (err) {
      toast(err.message || "\u540C\u6B65\u5931\u8D25");
    } finally {
      state.syncing = false;
      draw();
    }
  }
  function reconnectNow() {
    if (!transport) return bootConnection();
    transport.manualClose = false;
    transport.connect({ token: transport.token || saved?.token || "" }).catch(() => {
    });
  }
  function backToList() {
    state.screen = "sessions";
    state.tab = "sessions";
    state.detailId = "";
    state.detail = null;
    lastMsgHash = "";
    draw();
    refreshListQuiet();
  }
  function drawDetail() {
    const sess = state.detail?.session;
    const actions = [];
    if (sess) {
      actions.push(el("button", {
        type: "button",
        class: "m-btn-small" + (sess.pinned ? " is-on" : ""),
        text: sess.pinned ? "\u5DF2\u7F6E\u9876" : "\u7F6E\u9876",
        onClick: async () => {
          try {
            await transport.call("mwAgentSessionPin", { id: sess.id, pinned: !sess.pinned });
            await fetchDetailIncremental({ forceFull: false });
            drawDetail();
            refreshListQuiet();
          } catch (err) {
            toast(err.message);
          }
        }
      }));
      if (sess.agent_type === "doubao") {
        actions.push(el("button", {
          type: "button",
          class: "m-btn-small",
          text: "\u5237\u65B0\u5386\u53F2",
          onClick: async () => {
            try {
              state.detail = await transport.call("mwAgentSessionOpen", { id: sess.id, refresh: true });
              lastMsgHash = "";
              drawDetail();
            } catch (err) {
              toast(err.message);
            }
          }
        }));
      }
    }
    const composerWrap = el("div", { id: "mComposerWrap", class: "m-composer-wrap" });
    const msgWrap = el("main", { id: "mMsgScroll", class: "m-msg-scroll" }, [
      el("div", { id: "mMsgList", class: "m-msg-list" }, state.detail ? [] : [el("p", { class: "m-muted m-center-pad", text: "\u52A0\u8F7D\u6D88\u606F\u4E2D\u2026" })])
    ]);
    const backBottom = el("button", {
      type: "button",
      id: "mBackBottomBtn",
      class: "m-back-bottom",
      text: detailNewBelow > 0 ? `\u2193 ${detailNewBelow} \u6761\u65B0\u6D88\u606F` : "\u2193 \u56DE\u5230\u5E95\u90E8",
      onClick: () => scrollDetailToBottom()
    });
    backBottom.hidden = true;
    const msgStage = el("div", { class: "m-msg-stage" }, [msgWrap, backBottom]);
    const page = el("div", { class: "m-page m-detail-page" }, [
      topbar({ title: sess?.title || "\u4F1A\u8BDD\u8BE6\u60C5", back: true, actions }),
      el("div", { id: "mBanner", class: "m-banner", hidden: state.conn === "online" }, [
        el("span", { class: "m-banner-text" }),
        el("button", { type: "button", text: "\u91CD\u8FDE", onClick: reconnectNow })
      ]),
      el("div", { id: "mModelBar", class: "m-model-bar", hidden: !sess || sess.agent_type !== "codex" }),
      msgStage,
      composerWrap
    ]);
    msgWrap.addEventListener("scroll", updateBackBottomBtn, { passive: true });
    app.replaceChildren(page);
    renderModelBar();
    drawBanner();
    if (state.detail) {
      drawDetailMessages(true, true);
      drawComposer();
      requestAnimationFrame(updateBackBottomBtn);
    } else if (sess === void 0) {
      drawDetailHead();
    }
  }
  function drawDetailHead() {
    const h1 = document.querySelector(".m-topbar-title");
    if (h1 && state.detail?.session) h1.textContent = state.detail.session.title || "\u4F1A\u8BDD\u8BE6\u60C5";
    renderModelBar();
  }
  var renamingSession = false;
  function beginRenameSession() {
    openRenameSheet();
  }
  function openRenameSheet() {
    const sess = state.detail?.session;
    if (!sess || renamingSession) return;
    document.getElementById("mRenameMask")?.remove();
    const mask = el("div", {
      id: "mRenameMask",
      class: "m-sheet-mask",
      onClick: (event) => {
        if (event.target === event.currentTarget) mask.remove();
      }
    });
    const input = el("input", {
      class: "m-sheet-input",
      type: "text",
      value: sess.title || "",
      placeholder: "\u8F93\u5165\u4F1A\u8BDD\u540D\u79F0",
      maxlength: "120",
      autocomplete: "off"
    });
    const save = el("button", { type: "button", class: "m-btn-primary m-sheet-apply", text: "\u4FDD\u5B58" });
    const performSave = async () => {
      const title = String(input.value || "").trim().slice(0, 120);
      if (!title) {
        toast("\u4F1A\u8BDD\u540D\u4E0D\u80FD\u4E3A\u7A7A");
        return;
      }
      if (title === sess.title) {
        mask.remove();
        return;
      }
      renamingSession = true;
      save.disabled = true;
      save.textContent = "\u4FDD\u5B58\u4E2D\u2026";
      try {
        const res = await transport.call("mwAgentSessionRename", { id: sess.id, title });
        const nextTitle = res?.renamed?.title || title;
        if (state.detail?.session?.id === sess.id) {
          state.detail.session = { ...state.detail.session, title: nextTitle, title_manual: 1 };
          scheduleDetailCachePersist(state.detail);
        }
        if (res?.sessions) state.list = res;
        drawDetailHead();
        mask.remove();
        toast("\u5DF2\u6539\u540D");
      } catch (error2) {
        toast(String(error2?.message || error2));
        save.disabled = false;
        save.textContent = "\u4FDD\u5B58";
      } finally {
        renamingSession = false;
      }
    };
    save.addEventListener("click", performSave);
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        performSave();
      }
    });
    const card = el("div", { class: "m-sheet-card", onClick: (event) => event.stopPropagation() }, [
      el("div", { class: "m-sheet-head" }, [
        el("strong", { text: "\u91CD\u547D\u540D\u4F1A\u8BDD" }),
        el("button", { type: "button", class: "m-link-btn", text: "\u5173\u95ED", onClick: () => mask.remove() })
      ]),
      el("p", { class: "m-sheet-status", text: "\u4E09\u7AEF\u53CC\u5411\u8986\u76D6\uFF1A\u8C01\u6700\u540E\u6539\u8C01\u751F\u6548\uFF0C\u4E0A\u6E38\u6539\u540D\u4F1A\u8986\u76D6\u672C\u673A\u540D\u3002" }),
      input,
      save
    ]);
    mask.append(card);
    document.body.append(mask);
    setTimeout(() => {
      try {
        input.focus();
        input.select();
      } catch {
      }
    }, 30);
  }
  var EFFORT_TEXT = { "": "\u9ED8\u8BA4\u5F3A\u5EA6", none: "\u65E0", minimal: "\u6700\u4F4E", low: "\u4F4E", medium: "\u4E2D", high: "\u9AD8", xhigh: "\u6781\u9AD8", max: "\u6700\u9AD8" };
  var effortText = (e) => EFFORT_TEXT[e] || e || "\u9ED8\u8BA4\u5F3A\u5EA6";
  function renderModelBar() {
    const bar = document.getElementById("mModelBar");
    if (!bar) return;
    const sess = state.detail?.session;
    if (!sess || sess.agent_type !== "codex") {
      bar.hidden = true;
      return;
    }
    bar.hidden = false;
    const modelLabel = sess.model ? sess.model : "\u9ED8\u8BA4\u6A21\u578B";
    bar.replaceChildren(
      el("button", { type: "button", class: "m-model-chip is-model", text: `${modelLabel} \u2304`, onClick: () => openModelSheet(sess.id) }),
      el("button", { type: "button", class: "m-model-chip", text: `\u63A8\u7406\uFF1A${effortText(sess.effort)}`, onClick: () => openModelSheet(sess.id) }),
      el("span", { class: "m-model-bar-hint", text: "\u5207\u6362\u6A21\u578B/\u5F3A\u5EA6" })
    );
  }
  function openModelSheet(sessionId) {
    document.getElementById("mModelSheetMask")?.remove();
    let selectedModel = state.detail?.session?.model || "";
    let selectedEffort = state.detail?.session?.effort || "";
    const mask = el("div", { id: "mModelSheetMask", class: "m-sheet-mask", onClick: (e) => {
      if (e.target === e.currentTarget) mask.remove();
    } });
    const modelListEl = el("div", { class: "m-sheet-models" });
    const effortListEl = el("div", { class: "m-sheet-efforts" });
    const statusEl = el("p", { class: "m-sheet-status", text: "\u6B63\u5728\u52A0\u8F7D\u6A21\u578B\u76EE\u5F55\u2026" });
    const inputEl = el("input", { class: "m-sheet-input", type: "text", placeholder: "\u4E5F\u53EF\u624B\u52A8\u8F93\u5165\u6A21\u578B ID\uFF08\u5982 deepseek-v4-pro\uFF09", value: "" });
    const DEFAULT_EFFORTS = [
      { value: "", label: "\u9ED8\u8BA4" },
      { value: "low", label: "\u4F4E" },
      { value: "medium", label: "\u4E2D" },
      { value: "high", label: "\u9AD8" },
      { value: "xhigh", label: "\u6781\u9AD8" },
      { value: "max", label: "\u6700\u9AD8" }
    ];
    function renderOpts(models) {
      const all = [{ id: "", name: "\u9ED8\u8BA4\u6A21\u578B\uFF08\u8DDF\u968F Codex \u914D\u7F6E\uFF09", description: "\u4F7F\u7528\u8D26\u53F7\u9ED8\u8BA4\u6A21\u578B\u4E0E\u5F3A\u5EA6", defaultEffort: "", efforts: ["low", "medium", "high", "xhigh", "max"] }, ...models];
      modelListEl.replaceChildren(...all.map((m) => {
        const sel = m.id === selectedModel;
        return el("button", {
          type: "button",
          class: "m-sheet-model-row" + (sel ? " is-sel" : ""),
          onClick: () => {
            selectedModel = m.id;
            const allowed = m.efforts || [];
            if (selectedEffort && !allowed.includes(selectedEffort)) selectedEffort = m.defaultEffort || "medium";
            renderOpts(models);
          }
        }, [
          el("div", { class: "m-sheet-model-text" }, [
            el("div", { class: "m-sheet-model-name", text: m.name || m.id }),
            m.description ? el("div", { class: "m-sheet-model-desc", text: m.description }) : null
          ]),
          sel ? el("span", { class: "m-sheet-check", text: "\u2713" }) : null
        ]);
      }));
      const found = all.find((m) => m.id === selectedModel) || all[0];
      const effs = found.efforts && found.efforts.length ? found.efforts : ["low", "medium", "high", "xhigh", "max"];
      const chips = [{ value: "", label: "\u9ED8\u8BA4" }, ...effs.map((v) => ({ value: v, label: EFFORT_TEXT[v] || v }))];
      effortListEl.replaceChildren(...chips.map((e) => el("button", {
        type: "button",
        class: "m-effort-chip" + (e.value === selectedEffort ? " is-sel" : ""),
        text: e.label,
        onClick: () => {
          selectedEffort = e.value;
          renderOpts(models);
        }
      })));
    }
    const applyBtn = el("button", {
      type: "button",
      class: "m-btn-primary m-sheet-apply",
      text: "\u5E94\u7528",
      onClick: async () => {
        const manual = inputEl.value.trim();
        const mId = manual || selectedModel;
        applyBtn.disabled = true;
        applyBtn.textContent = "\u5E94\u7528\u4E2D\u2026";
        try {
          await transport.call("mwAgentSessionSetModel", { id: sessionId, model: mId, effort: selectedEffort });
          if (state.detail?.session?.id === sessionId) {
            state.detail.session = { ...state.detail.session, model: mId, effort: selectedEffort };
            scheduleDetailCachePersist(state.detail);
            renderModelBar();
          }
          mask.remove();
          toast("\u5DF2\u5207\u6362\u6A21\u578B\u4E0E\u63A8\u7406\u5F3A\u5EA6\uFF0C\u4E0B\u6761\u6D88\u606F\u751F\u6548");
        } catch (err) {
          toast(err.message || "\u4FDD\u5B58\u5931\u8D25");
          applyBtn.disabled = false;
          applyBtn.textContent = "\u5E94\u7528";
        }
      }
    });
    renderOpts(h5ModelCatalogCache || []);
    const card = el("div", { class: "m-sheet-card", onClick: (e) => e.stopPropagation() }, [
      el("div", { class: "m-sheet-head" }, [
        el("strong", { text: "\u5207\u6362\u6A21\u578B\u4E0E\u63A8\u7406\u5F3A\u5EA6" }),
        el("button", { type: "button", class: "m-link-btn", text: "\u5173\u95ED", onClick: () => mask.remove() })
      ]),
      statusEl,
      el("div", { class: "m-sheet-scroll" }, [
        el("div", { class: "m-sheet-label", text: "\u6A21\u578B" }),
        modelListEl,
        el("div", { class: "m-sheet-label", text: "\u63A8\u7406\u5F3A\u5EA6" }),
        effortListEl,
        el("div", { class: "m-sheet-label", text: "\u81EA\u5B9A\u4E49\u6A21\u578B\u6807\u8BC6\uFF08\u53EF\u9009\uFF09" }),
        inputEl
      ]),
      applyBtn
    ]);
    mask.append(card);
    document.body.append(mask);
    transport.call("mwAgentSessionModels", { refresh: false }).then((res) => {
      const models = Array.isArray(res?.models) ? res.models : [];
      if (models.length) h5ModelCatalogCache = models;
      if (!mask.isConnected) return;
      statusEl.textContent = models.length ? res.stale ? "\u5728\u7EBF\u76EE\u5F55\u6682\u4E0D\u53EF\u8FBE\uFF0C\u4F7F\u7528\u7F13\u5B58\u6A21\u578B\u5217\u8868" : `\u5DF2\u52A0\u8F7D ${models.length} \u4E2A Codex \u6A21\u578B` : "\u76EE\u5F55\u4E3A\u7A7A\uFF0C\u53EF\u5728\u4E0B\u65B9\u624B\u52A8\u8F93\u5165\u6A21\u578B\u6807\u8BC6";
      renderOpts(models);
    }).catch((err) => {
      if (mask.isConnected) statusEl.textContent = `${err?.message || "\u83B7\u53D6\u6A21\u578B\u76EE\u5F55\u5931\u8D25"}\uFF0C\u53EF\u624B\u52A8\u8F93\u5165\u6A21\u578B\u6807\u8BC6`;
    });
  }
  function updateBackBottomBtn() {
    const scroller = document.getElementById("mMsgScroll");
    const btn = document.getElementById("mBackBottomBtn");
    if (!scroller || !btn) return;
    const dist = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    if (dist < 80 && detailNewBelow) detailNewBelow = 0;
    const show = dist > 280 || detailNewBelow > 0 && dist > 100;
    btn.hidden = !show;
    if (show) btn.textContent = detailNewBelow > 0 ? `\u2193 ${detailNewBelow} \u6761\u65B0\u6D88\u606F` : "\u2193 \u56DE\u5230\u5E95\u90E8";
  }
  function scrollDetailToBottom() {
    const scroller = document.getElementById("mMsgScroll");
    if (!scroller) return;
    detailNewBelow = 0;
    scroller.scrollTo({ top: scroller.scrollHeight, behavior: "smooth" });
    setTimeout(updateBackBottomBtn, 350);
  }
  async function changeTypeTab(nextType, direction = 0, types = null) {
    if (state.agentType === nextType) return;
    state.agentType = nextType;
    applyCachedListSync();
    if (!state.list) state.list = { sessions: [], unreadSummary: {}, enabled: true };
    draw();
    if (direction !== 0) {
      const sc = document.querySelector(".m-sessions-scroll");
      if (sc) sc.classList.add(direction > 0 ? "m-swipe-in-left" : "m-swipe-in-right");
    }
    try {
      await refreshList();
      if (state.screen !== "detail" && state.tab === "sessions") draw();
    } catch (err) {
      if (!applyCachedListSync()) toast(err.message || "\u52A0\u8F7D\u4F1A\u8BDD\u5931\u8D25");
    }
  }
  function readIndicatorBox() {
    const ind = document.getElementById("mTypeIndicator");
    if (!ind) return null;
    const tf = ind.style.transform || "";
    const m = tf.match(/translateX\(([-\d.]+)px\)/);
    const w = parseFloat(ind.style.width);
    if (!m || !Number.isFinite(w)) return lastIndicatorBox;
    return { left: parseFloat(m[1]) || 0, width: w };
  }
  function positionIndicatorAtFraction(frac, live = false) {
    const bar = document.getElementById("mTypeTabs");
    const ind = document.getElementById("mTypeIndicator");
    if (!bar || !ind) return;
    const pills = [...bar.querySelectorAll(".m-type-tab")];
    if (!pills.length) return;
    const f = Math.max(0, Math.min(pills.length - 1, frac));
    const i0 = Math.floor(f), i1 = Math.ceil(f), t = f - i0;
    const b0 = pills[i0], b1 = pills[i1];
    const left = b0.offsetLeft * (1 - t) + b1.offsetLeft * t;
    const width = b0.offsetWidth * (1 - t) + b1.offsetWidth * t;
    ind.style.transition = live ? "none" : "transform 220ms cubic-bezier(.2,0,0,1), width 220ms cubic-bezier(.2,0,0,1)";
    ind.style.width = `${width.toFixed(1)}px`;
    ind.style.transform = `translateX(${left.toFixed(1)}px)`;
    lastIndicatorBox = { left, width };
  }
  function placeTypeIndicatorAfterDraw() {
    const bar = document.getElementById("mTypeTabs");
    if (!bar) return;
    const active = bar.querySelector(".m-type-tab.is-active") || bar.querySelector(".m-type-tab");
    const ind = document.getElementById("mTypeIndicator");
    if (!active || !ind) return;
    const targetLeft = active.offsetLeft, targetWidth = active.offsetWidth;
    ind.style.width = `${targetWidth}px`;
    ind.style.transform = `translateX(${targetLeft}px)`;
    const from = lastIndicatorBox;
    lastIndicatorBox = { left: targetLeft, width: targetWidth };
    if (from && (Math.abs(from.left - targetLeft) > 1 || Math.abs(from.width - targetWidth) > 1)) {
      typeIndicatorAnim?.cancel?.();
      try {
        typeIndicatorAnim = ind.animate([
          { transform: `translateX(${from.left}px)`, width: `${from.width}px` },
          { transform: `translateX(${targetLeft}px)`, width: `${targetWidth}px` }
        ], { duration: 240, easing: "cubic-bezier(.2,0,0,1)" });
      } catch {
      }
    }
  }
  function drawDetailMessages(force = false, scrollBottom = false) {
    const container = document.getElementById("mMsgList");
    const scroller = document.getElementById("mMsgScroll");
    if (!container || !scroller || !state.detail) return;
    const msgs = state.detail.messages || [];
    const sig = hashText(msgs.map((m) => `${m.seq}:${m.kind}:${m.meta?.status || ""}:${m.body || ""}`).join("|"));
    if (!force && sig === lastMsgHash) {
      if (scrollBottom) scroller.scrollTop = scroller.scrollHeight;
      return;
    }
    const nearBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 120;
    const prevTop = scroller.scrollTop;
    lastMsgHash = sig;
    container.replaceChildren(...msgs.map((m) => messageNode(m)));
    hydrateImagesIn(container);
    const curMax = maxSeqOf(msgs);
    if (scrollBottom) detailNewBelow = 0;
    if (nearBottom || scrollBottom) requestAnimationFrame(() => {
      scroller.scrollTop = scroller.scrollHeight;
    });
    else {
      scroller.scrollTop = prevTop;
      if (curMax > 0) detailNewBelow = Math.min(99, detailNewBelow + 1);
    }
    drawComposer();
    requestAnimationFrame(updateBackBottomBtn);
  }
  function messageNode(m) {
    const isUser = m.role === "user";
    const kind = m.kind || "chat";
    const rolePill = kind === "handoff-in" ? '<span class="m-pill is-handoff">\u4EA4\u63A5</span>' : isUser ? '<span class="m-pill is-user">\u7528\u6237</span>' : kind === "handoff" ? '<span class="m-pill is-handoff">\u4EA4\u63A5</span>' : kind === "receipt" ? '<span class="m-pill is-receipt">\u56DE\u6267</span>' : pillHtml(state.detail?.session?.agent_type || "codex");
    const cls = [
      "m-msg",
      isUser ? "is-user" : "is-assistant",
      kind !== "chat" ? `is-kind-${kind}` : "",
      kind === "progress" && m.meta?.status === "running" ? "is-running" : ""
    ].filter(Boolean).join(" ");
    const forkTag = m.meta?.forked ? '<span class="m-fork-pill" title="\u539F\u4F1A\u8BDD\u6B63\u88AB Codex \u684C\u9762\u5199\u9501\u5360\u7528\uFF0C\u5DF2\u5728\u5E26\u5B8C\u6574\u4E0A\u4E0B\u6587\u7684\u4E34\u65F6\u5206\u652F\u4EE3\u6267\u884C\u5E76\u56DE\u5199">\u5206\u652F\u4EE3\u6267\u884C</span>' : "";
    const head = el("div", { class: "m-msg-head" }, [
      el("span", { html: rolePill + forkTag }),
      el("time", { class: "m-msg-time", text: m.meta?.timeApprox ? "" : fmtFullTime(m.at) })
    ]);
    const body = el("div", { class: "m-msg-body m-md" + (isAutomationMessage(m.body) ? " is-automation" : ""), html: renderMessageHtml(m.body || "") });
    const originInfo = kind === "handoff-in" ? { type: m.meta?.fromAgentType || "codex", text: `\u4EA4\u63A5\u81EA\u300C${m.meta?.fromLabel || "\u6765\u6E90\u4F1A\u8BDD"}\u300D` } : kind === "handoff" ? { type: "", text: `\u53D1\u9001\u81F3\u300C${m.meta?.targetLabel || "\u76EE\u6807\u667A\u80FD\u4F53"}\u300D` } : kind === "receipt" ? { type: "", text: `\u6765\u81EA\u300C${m.meta?.targetLabel || "\u4EA4\u63A5\u56DE\u6267"}\u300D` } : null;
    const origin = originInfo ? el("div", { class: "m-msg-origin" }, [
      ...originInfo.type ? [el("span", { html: pillHtml(originInfo.type) })] : [],
      el("span", { class: "m-msg-origin-title", text: originInfo.text })
    ]) : null;
    const node = el("article", { class: cls }, [head, ...origin ? [origin] : [], body]);
    const gallery = Array.isArray(m.meta?.images) ? m.meta.images.filter((x) => /^data:image\/(?:png|jpeg|webp|gif);base64,/.test(x?.src || "")) : [];
    if (gallery.length) {
      const g = el("div", { class: "m-img-gallery" });
      for (const item of gallery.slice(0, 4)) {
        g.append(el("img", { src: item.src, alt: "\u4F1A\u8BDD\u56FE\u7247", class: "m-msg-img", onClick: () => openLightbox(item.src) }));
      }
      node.append(g);
    }
    if (m.role === "assistant" && m.body && kind === "chat") {
      const paths = extractImagePaths(m.body).slice(0, 4);
      if (paths.length) {
        const pg = el("div", { class: "m-img-gallery", dataset: { pathsFor: String(m.seq) } });
        node.append(pg);
        for (const src of paths) loadRemoteImage(src, state.detail.session.id).then((url) => {
          if (!url || !pg.isConnected) return;
          const dup = [...pg.querySelectorAll("img")].some((im) => im.src === url);
          if (!dup) pg.append(el("img", { src: url, alt: "\u56FE\u7247", class: "m-msg-img", onClick: () => openLightbox(url) }));
        });
      }
    }
    return node;
  }
  async function loadRemoteImage(src, sessionId) {
    const key = `${sessionId}:${src}`;
    if (imageCache.has(key)) return imageCache.get(key);
    const p = transport.call("mwAgentSessionImage", { src, sessionId }).then((r) => {
      imageCache.set(key, r?.dataUrl || "");
      return r?.dataUrl || "";
    }).catch(() => {
      imageCache.set(key, "");
      return "";
    });
    imageCache.set(key, p);
    return p;
  }
  function hydrateImagesIn(container) {
    const sid = state.detail?.session?.id || "";
    for (const slot of container.querySelectorAll(".mw-md-image-slot")) {
      if (slot.dataset.hydrated === "1") continue;
      slot.dataset.hydrated = "1";
      const src = slot.dataset.imageSrc || "";
      if (src.startsWith("data:image/")) {
        const img = el("img", { src, class: "m-msg-img", alt: "\u56FE\u7247", onClick: () => openLightbox(src) });
        slot.replaceWith(img);
        continue;
      }
      loadRemoteImage(src, sid).then((url) => {
        if (!slot.isConnected) return;
        if (url) slot.replaceWith(el("img", { src: url, class: "m-msg-img", alt: "\u56FE\u7247", onClick: () => openLightbox(url) }));
        else slot.textContent = "\u56FE\u7247\u6682\u65F6\u65E0\u6CD5\u663E\u793A";
      });
    }
  }
  function openLightbox(src) {
    const overlay = el("div", { class: "m-lightbox", onClick: () => overlay.remove() }, [
      el("img", { src, class: "m-lightbox-img", alt: "\u5927\u56FE\u9884\u89C8" }),
      el("div", { class: "m-lightbox-tip", text: "\u70B9\u51FB\u4EFB\u610F\u5904\u5173\u95ED" })
    ]);
    document.body.append(overlay);
  }
  function drawComposer() {
    const wrap = document.getElementById("mComposerWrap");
    if (!wrap || !state.detail) return;
    const sess = state.detail.session;
    const supported = ["codex", "doubao", "ruyi"].includes(sess?.agent_type);
    const running = isTurnRunning() || state.sendingIds.has(sess.id);
    const existingInput = document.getElementById("mComposerInput");
    if (existingInput && state.draft !== existingInput.value) state.draft = existingInput.value;
    if (!supported) {
      wrap.replaceChildren(el("p", { class: "m-composer-tip", text: "\u8BE5\u667A\u80FD\u4F53\u7C7B\u578B\u6682\u4E0D\u652F\u6301\u76F4\u63A5\u5BF9\u8BDD\uFF08\u652F\u6301 Codex / \u8C46\u5305 / \u5982\u610F\uFF09\u3002" }));
      return;
    }
    const draft = handoffDraftOf(sess.id);
    const handoffBar = el("div", { class: "m-handoff-bar" }, [
      el("button", {
        type: "button",
        class: "m-handoff-entry" + (draft.targets.length ? " is-active" : ""),
        text: "\uFF20 \u667A\u80FD\u4F53\u4EA4\u63A5" + (draft.targets.length ? `\uFF08${draft.targets.length}\uFF09` : ""),
        onClick: () => openHandoffSheet(sess.id)
      }),
      ...draft.targets.length ? draft.targets.map((t) => el("span", { class: "m-handoff-chip" }, [
        document.createTextNode(t.label || t.ref || "\u76EE\u6807"),
        el("span", { class: "m-handoff-chip-x", text: "\xD7", onClick: () => toggleHandoffTarget(sess.id, t) })
      ])) : []
    ]);
    const ta = el("textarea", {
      id: "mComposerInput",
      class: "m-composer-input",
      rows: 1,
      placeholder: running ? "\u6B63\u5728\u6267\u884C\uFF0C\u53EF\u5728\u4E0A\u65B9\u6253\u65AD\u2026" : draft.targets.length ? "\u8F93\u5165\u8981\u4EA4\u63A5\u7ED9\u6240\u9009\u667A\u80FD\u4F53\u7684\u4EFB\u52A1\u5185\u5BB9\u2026" : `\u7ED9\u8FD9\u4E2A ${typeLabel(sess.agent_type)} \u4F1A\u8BDD\u53D1\u6D88\u606F\u2026`,
      value: state.draft,
      disabled: running,
      oninput: (e) => {
        state.draftById[sess.id] = e.target.value;
        state.draft = e.target.value;
        e.target.style.height = "auto";
        e.target.style.height = Math.min(120, e.target.scrollHeight) + "px";
      },
      onkeydown: (e) => {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !running) {
          e.preventDefault();
          if (draft.targets.length) dispatchHandoff();
          else sendMessage();
        }
      }
    });
    const controls = el("div", { class: "m-composer-bar" }, [
      el("span", { class: "m-muted-small", text: running ? "\u6267\u884C\u4E2D\uFF0C\u56DE\u590D\u5B9E\u65F6\u540C\u6B65\u2026" : "Ctrl/\u2318+Enter \u53D1\u9001" }),
      running ? el("button", {
        type: "button",
        class: "m-btn-interrupt",
        text: "\u6253\u65AD",
        onClick: async () => {
          try {
            await transport.call("mwAgentSessionInterrupt", { id: sess.id });
            toast("\u5DF2\u53D1\u9001\u6253\u65AD\u6307\u4EE4");
          } catch (err) {
            toast(err.message);
          }
          setTimeout(() => refreshDetailQuiet(), 500);
        }
      }) : el("button", {
        type: "button",
        class: "m-btn-send" + (draft.targets.length ? " is-handoff" : ""),
        text: state.handoffSending ? "\u6D3E\u53D1\u4E2D\u2026" : draft.targets.length ? "\u6D3E\u53D1\u4EA4\u63A5" : "\u53D1\u9001",
        onClick: () => {
          if (draft.targets.length) dispatchHandoff();
          else sendMessage();
        }
      })
    ]);
    wrap.replaceChildren(handoffBar, ta, controls);
  }
  async function dispatchHandoff() {
    const input = document.getElementById("mComposerInput");
    const text2 = (input ? input.value : state.draft).trim();
    const sess = state.detail?.session;
    if (!sess || !state.detailId) return;
    const draft = handoffDraftOf(sess.id);
    if (!draft.targets.length) {
      toast("\u8BF7\u5148\u901A\u8FC7\u300C\uFF20 \u667A\u80FD\u4F53\u4EA4\u63A5\u300D\u9009\u62E9\u76EE\u6807");
      return;
    }
    if (!text2) {
      toast("\u8BF7\u8F93\u5165\u8981\u4EA4\u63A5\u7684\u4EFB\u52A1\u5185\u5BB9");
      return;
    }
    if (state.handoffSending) return;
    state.handoffSending = true;
    drawComposer();
    const clientMsgId = crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + "-" + Math.random().toString(36).slice(2);
    try {
      await transport.call("mwAgentHandoffStart", {
        sourceSessionId: sess.id,
        body: text2,
        targets: draft.targets.map((t) => ({ kind: t.kind, ref: t.ref, sessionId: t.sessionId || void 0, label: t.label, agentType: t.agentType || void 0 })),
        clientMsgId
      });
      draft.targets = [];
      state.draft = "";
      state.draftById[sess.id] = "";
      if (input) input.value = "";
      toast("\u5DF2\u6D3E\u53D1\u4EA4\u63A5\uFF0C\u5B8C\u6210\u540E\u56DE\u6267\u4F1A\u5199\u56DE\u5F53\u524D\u4F1A\u8BDD");
    } catch (err) {
      toast(err?.message || "\u4EA4\u63A5\u5931\u8D25");
    } finally {
      state.handoffSending = false;
      if (state.screen === "detail" && state.detailId === sess.id && transport?.connected) {
        try {
          await fetchDetailIncremental({ scrollBottom: true });
          drawDetailHead();
        } catch {
        }
        refreshListQuiet();
      }
      if (state.screen === "detail") drawComposer();
    }
  }
  async function sendMessage() {
    const input = document.getElementById("mComposerInput");
    const text2 = (input ? input.value : state.draft).trim();
    if (!text2 || !state.detailId) return;
    const sessionId = state.detailId;
    state.draftById[sessionId] = "";
    state.draft = "";
    if (input) input.value = "";
    state.sendingIds.add(sessionId);
    const clientMsgId = crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + "-" + Math.random().toString(36).slice(2);
    const localMsg = { seq: -Date.now(), role: "user", body: text2, at: Date.now(), kind: "chat", localOptimistic: true };
    state.detail = { ...state.detail, messages: [...state.detail?.messages || [], localMsg] };
    drawDetailMessages(true, true);
    drawComposer();
    try {
      await transport.call("mwAgentSessionSend", { id: sessionId, body: text2, clientMsgId });
    } catch (err) {
      toast(err.message || "\u53D1\u9001\u5931\u8D25");
    } finally {
      state.sendingIds.delete(sessionId);
      if (state.screen === "detail" && state.detailId === sessionId && transport?.connected) {
        try {
          await fetchDetailIncremental({ scrollBottom: true });
          drawDetailHead();
        } catch {
        }
        refreshListQuiet();
      }
    }
  }
  var BOARD_STAGES = ["doing", "review", "done", "stuck"];
  var BOARD_STAGE_TITLES = { doing: "\u5728\u505A", review: "\u5F85\u5408\u5E76", done: "\u5DF2\u5B8C\u6210", stuck: "\u505C\u6EDE" };
  var BOARD_KIND_TITLES = { feat: "\u9700\u6C42", fix: "\u7F3A\u9677" };
  var BOARD_ROW_PREVIEW = 24;
  function boardCleanSubject(text2) {
    return String(text2 || "").replace(/^(feat|fix|hotfix|bugfix|feature|docs|chore|refactor|test|ci|build|style|perf|release)(\([^)]*\))?[:：]\s*/i, "").trim();
  }
  function boardHeadline(item) {
    const subjects = (item.subjects || []).map(boardCleanSubject).filter(Boolean);
    const preferred = (item.subjects || []).map(boardCleanSubject).find((text3, i) => text3 && /^(feat|fix)/i.test(String((item.subjects || [])[i] || "")));
    const text2 = preferred || subjects[0] || item.title || item.feature || item.repo || "\u672A\u547D\u540D\u4E8B\u9879";
    return text2.length > 64 ? `${text2.slice(0, 64)}\u2026` : text2;
  }
  function boardHasWork(item) {
    if (Number(item.dirty || 0) > 0 || Number(item.own || 0) > 0) return true;
    return (item.subjects || []).some((text2) => !/^(initial commit|orphan|root commit)$/i.test(String(text2 || "").trim()));
  }
  function boardRelative(ts) {
    let n = Number(ts);
    if (!n) return "";
    if (n < 1e12) n *= 1e3;
    const diff = Math.max(0, Date.now() - n);
    if (diff < 6e4) return "\u521A\u521A";
    const mins = Math.floor(diff / 6e4);
    if (mins < 60) return `${mins} \u5206\u949F\u524D`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours} \u5C0F\u65F6\u524D`;
    const days = Math.floor(hours / 24);
    if (days < 45) return `${days} \u5929\u524D`;
    return `${Math.round(days / 30)} \u4E2A\u6708\u524D`;
  }
  async function copyText(text2) {
    try {
      await navigator.clipboard.writeText(text2);
      return true;
    } catch {
    }
    const area = document.createElement("textarea");
    area.value = text2;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.append(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
    }
    area.remove();
    return ok;
  }
  async function loadBoard(force = false) {
    if (!transport?.connected) {
      state.boardError = "\u684C\u9762\u7AEF\u672A\u8FDE\u63A5";
      draw();
      return;
    }
    state.boardLoading = true;
    state.boardError = "";
    draw();
    try {
      state.board = await transport.call("mwWorktreeBoard", force ? { force: true } : {});
    } catch (err) {
      state.boardError = err?.message || "\u8BFB\u53D6\u5931\u8D25";
    } finally {
      state.boardLoading = false;
      if ((state.tab === "board" || state.screen === "board") && state.screen !== "detail") draw();
    }
  }
  function boardCard(item, opts = {}) {
    const kindText = BOARD_KIND_TITLES[item.kind];
    const reason = item.stage === "review" ? Number(item.ahead) > 0 ? "\u8FD8\u6CA1\u63A8\u5230\u8FDC\u7AEF" : "\u7B49\u5408\u5E76\u8FDB\u4E3B\u5E72" : item.stage === "doing" ? "\u6709\u6539\u52A8\u6CA1\u63D0\u4EA4" : "";
    return el("button", {
      type: "button",
      class: `m-board-card is-${item.stage}`,
      onClick: async () => {
        const ok = await copyText(item.path || "");
        toast(ok ? `\u5DF2\u590D\u5236\u8DEF\u5F84\uFF1A${item.path}` : item.path || "\u6CA1\u6709\u8DEF\u5F84");
      }
    }, [
      el("div", { class: "m-board-card-top" }, [
        opts.hideStage ? null : el("span", { class: `m-board-stage is-${item.stage}`, text: BOARD_STAGE_TITLES[item.stage] || "\u4E8B\u9879" }),
        kindText ? el("span", { class: `m-board-kind is-${item.kind}`, text: kindText }) : null,
        opts.hideStage ? el("span", { class: "m-board-repo", text: boardTreeLabel(item) }) : item.repoShort ? el("span", { class: "m-board-repo", text: item.repoShort }) : null
      ]),
      el("b", { class: "m-board-card-title", text: boardHeadline(item) }),
      el("div", { class: "m-board-card-meta" }, [
        el("span", { class: "m-board-time", text: boardRelative(item.lastCommit) }),
        Number(item.weekCommits) > 0 ? el("span", { class: "m-board-chip", text: `\u672C\u5468 ${item.weekCommits} \u6B21\u63D0\u4EA4` }) : null,
        reason ? el("span", { class: "m-board-reason", text: reason }) : null
      ])
    ]);
  }
  function boardTreeLabel(item) {
    const raw = String(item.feature || item.repoShort || "");
    return raw.length > 18 ? `${raw.slice(0, 18)}\u2026` : raw;
  }
  function boardRowTrack(repo, stage, list2) {
    const expandedKey = `board-row:${repo}:${stage}`;
    const isExpanded = state.boardExpanded.has(expandedKey);
    const visible = isExpanded ? list2 : list2.slice(0, BOARD_ROW_PREVIEW);
    const track = el("div", { class: "m-board-track" }, visible.map((item) => boardCard(item, { hideStage: true })));
    if (list2.length > visible.length) {
      track.append(el("button", {
        type: "button",
        class: "m-board-track-more",
        text: `\uFF0B ${list2.length - visible.length}`,
        onClick: () => {
          state.boardExpanded.add(expandedKey);
          draw();
        }
      }));
    } else if (isExpanded) {
      track.append(el("button", {
        type: "button",
        class: "m-board-track-more",
        text: "\u6536\u8D77",
        onClick: () => {
          state.boardExpanded.delete(expandedKey);
          draw();
        }
      }));
    }
    return track;
  }
  function boardMatrixView(items) {
    const byRepo = /* @__PURE__ */ new Map();
    for (const item of items) {
      const key = item.repo || "\u5176\u5B83";
      if (!byRepo.has(key)) byRepo.set(key, []);
      byRepo.get(key).push(item);
    }
    const groups = [...byRepo.entries()].map(([repo, list2]) => {
      list2.sort((a, b) => Number(b.weekCommits) - Number(a.weekCommits) || Number(b.lastCommit) - Number(a.lastCommit));
      const week = list2.reduce((sum, item) => sum + Number(item.weekCommits || 0), 0);
      const counts = {};
      BOARD_STAGES.forEach((stage) => {
        counts[stage] = list2.filter((it) => it.stage === stage).length;
      });
      return { repo, list: list2, week, counts, lastCommit: Math.max(...list2.map((item) => Number(item.lastCommit) || 0)) };
    }).sort((a, b) => b.week - a.week || b.lastCommit - a.lastCommit);
    return groups.map((group) => {
      const collapsed = state.boardCollapsed?.has(group.repo);
      const toggle = () => {
        if (!state.boardCollapsed) state.boardCollapsed = /* @__PURE__ */ new Set();
        if (state.boardCollapsed.has(group.repo)) state.boardCollapsed.delete(group.repo);
        else state.boardCollapsed.add(group.repo);
        draw();
      };
      return el("section", { class: "m-board-project" + (collapsed ? " is-collapsed" : "") }, [
        el("div", { class: "m-board-project-head", role: "button", "aria-expanded": collapsed ? "false" : "true", onClick: toggle }, [
          el("div", { class: "m-board-project-name" }, [
            el("span", { class: "m-board-caret", text: collapsed ? "\u25B8" : "\u25BE" }),
            el("b", { text: group.repo }),
            el("span", { class: "m-board-group-summary", text: `\u672C\u5468 ${group.week} \u6B21\u63D0\u4EA4 \xB7 \u5171 ${group.list.length} \u9879` })
          ]),
          el("div", { class: "m-board-pbadges" }, BOARD_STAGES.map((stage) => el("span", {
            class: `m-board-pbadge is-${stage}` + (group.counts[stage] ? "" : " is-zero"),
            text: `${BOARD_STAGE_TITLES[stage]} ${group.counts[stage]}`
          })))
        ]),
        ...collapsed ? [] : BOARD_STAGES.map((stage) => {
          const list2 = group.list.filter((item) => item.stage === stage);
          return el("div", { class: `m-board-row is-${stage}` + (list2.length ? "" : " is-empty") }, [
            el("div", { class: "m-board-row-label" }, [
              el("i", { class: `m-board-dot is-${stage}` }),
              el("span", { text: BOARD_STAGE_TITLES[stage] }),
              el("em", { text: String(list2.length) })
            ]),
            list2.length ? boardRowTrack(group.repo, stage, list2) : el("span", { class: "m-board-row-none", text: "\u6682\u65E0" })
          ]);
        })
      ]);
    });
  }
  function drawBoard() {
    const board = state.board;
    const stats = board?.stats || {};
    const items = board ? BOARD_STAGES.flatMap((stage) => board.stages?.[stage] || []).filter(boardHasWork) : [];
    const counts = {};
    BOARD_STAGES.forEach((stage) => {
      counts[stage] = items.filter((it) => it.stage === stage).length;
    });
    const headParts = [];
    if (board) {
      headParts.push(el("div", { class: "m-board-sub", text: `${items.length} \u9879\u5728\u529E \xB7 \u5171 ${board.total} \u4E2A\u5DE5\u4F5C\u6811 \xB7 \u672C\u5468 ${stats.weekCommits || 0} \u6B21\u63D0\u4EA4` }));
      headParts.push(el("div", { class: "m-board-statline" }, [
        el("span", { class: "m-board-stat is-doing", text: `\u5728\u505A ${counts.doing || 0}` }),
        el("span", { class: "m-board-stat is-review", text: `\u5F85\u5408\u5E76 ${counts.review || 0}` }),
        el("span", { class: "m-board-stat is-done", text: `\u5DF2\u5B8C\u6210 ${counts.done || 0}` }),
        el("span", { class: "m-board-stat is-stuck", text: `\u505C\u6EDE ${counts.stuck || 0}` })
      ]));
    }
    let content;
    if (state.boardError) {
      content = [el("div", { class: "m-empty", text: `\u8BFB\u53D6\u5931\u8D25\uFF1A${state.boardError}` })];
    } else if (!board) {
      content = [el("div", { class: "m-loading", text: state.boardLoading ? "\u6B63\u5728\u7EDF\u8BA1\u672C\u673A\u5DE5\u4F5C\u6811\u2026" : "\u70B9\u53F3\u4E0A\u89D2\u5237\u65B0\u8BFB\u53D6\u8FDB\u5C55" })];
    } else if (!items.length) {
      content = [el("div", { class: "m-empty", text: "\u8FD8\u6CA1\u6709\u53EF\u5C55\u793A\u7684\u4E8B\u9879" })];
    } else {
      content = boardMatrixView(items);
    }
    const page = el("div", { class: "m-page" }, [
      topbar({
        title: "\u9879\u76EE\u8FDB\u5C55",
        actions: [el("button", {
          type: "button",
          class: "m-btn-small",
          text: state.boardLoading ? "\u7EDF\u8BA1\u4E2D\u2026" : "\u5237\u65B0",
          disabled: state.boardLoading,
          onClick: () => loadBoard(true)
        })]
      }),
      el("div", { id: "mBanner", class: "m-banner", hidden: state.conn === "online" }, [el("span", { class: "m-banner-text" })]),
      el("div", { class: "m-board-toolbar" }, headParts),
      el("main", { class: "m-scroll-body m-board-body" }, content),
      tabbar()
    ]);
    app.replaceChildren(page);
    drawBanner();
  }
  function drawNotices() {
    const data = state.notices?.rows ? state.notices : { rows: [], unread: 0 };
    const page = el("div", { class: "m-page" }, [
      topbar({
        title: "\u901A\u77E5\u4E0E\u540C\u6B65\u8BB0\u5F55",
        actions: [data.unread > 0 ? el("button", { type: "button", class: "m-btn-small", text: "\u5168\u90E8\u5DF2\u8BFB", onClick: async () => {
          try {
            await transport.call("mwNoticeRead", { all: true });
            await refreshNoticesQuiet();
          } catch (err) {
            toast(err.message);
          }
        } }) : null]
      }),
      el("div", { id: "mBanner", class: "m-banner", hidden: state.conn === "online" }, [el("span", { class: "m-banner-text" })]),
      el("main", { class: "m-scroll-body" }, [
        el("div", { class: "m-notice-list" }, data.rows.length ? data.rows.map((n) => el("div", {
          class: "m-notice-card" + (!n.read_at ? " is-unread" : ""),
          onClick: async () => {
            if (!n.read_at) {
              try {
                await transport.call("mwNoticeRead", { ids: [n.id] });
                await refreshNoticesQuiet();
              } catch {
              }
            }
          }
        }, [
          el("div", { class: "m-notice-top" }, [
            el("span", { class: "m-notice-title", text: (n.read_at ? "" : "\u25CF ") + (n.title || "") }),
            el("time", { class: "m-muted-small", text: fmtTime(n.created_at) })
          ]),
          el("p", { class: "m-notice-body", text: n.body || "" })
        ])) : [el("div", { class: "m-empty", text: "\u6682\u65E0\u901A\u77E5" })])
      ]),
      tabbar()
    ]);
    app.replaceChildren(page);
    drawBanner();
  }
  function drawMe() {
    const channelText = state.channel === "relay" ? "\u516C\u7F51\u4E2D\u7EE7" : "\u5C40\u57DF\u7F51\u76F4\u8FDE";
    const page = el("div", { class: "m-page" }, [
      topbar({ title: "\u8FDE\u63A5\u4E0E\u8BBE\u5907" }),
      el("main", { class: "m-scroll-body" }, [
        el("div", { class: "m-me-card" }, [
          el("div", { class: "m-me-row" }, [el("span", { class: "m-muted", text: "\u8FDE\u63A5\u72B6\u6001" }), el("span", { text: state.conn === "online" ? "\u5DF2\u8FDE\u63A5\u684C\u9762\u7AEF" : "\u672A\u8FDE\u63A5" })]),
          el("div", { class: "m-me-row" }, [el("span", { class: "m-muted", text: "\u5F53\u524D\u901A\u9053" }), el("span", { text: channelText })]),
          el("div", { class: "m-me-row" }, [el("span", { class: "m-muted", text: "\u8BBE\u5907\u540D\u79F0" }), el("span", { text: saved?.deviceName || "\u672C\u673A\u624B\u673A\u6D4F\u89C8\u5668" })]),
          el("div", { class: "m-me-row" }, [el("span", { class: "m-muted", text: "\u8FDE\u63A5\u5730\u5740" }), el("span", { class: "m-ellipsis", text: currentWsUrl || "-" })]),
          el("p", { class: "m-hint", text: "\u540C\u4E00 Wi-Fi \u4E0B\u53EF\u4F7F\u7528\u684C\u9762\u7AEF\u4E8C\u7EF4\u7801\u5DE6\u4FA7\u7684\u300C\u5C40\u57DF\u7F51\u76F4\u8FDE\u300D\u5730\u5740\uFF0C\u5EF6\u8FDF\u66F4\u4F4E\uFF1B\u51FA\u95E8\u5728\u5916\u4F7F\u7528\u53F3\u4FA7\u300C\u516C\u7F51\u4E2D\u7EE7\u300D\u4E8C\u7EF4\u7801\u5373\u53EF\u8FDC\u7A0B\u6307\u6325\u7535\u8111\u3002" }),
          el("button", { type: "button", class: "m-btn-secondary m-btn-block", text: "\u91CD\u65B0\u8FDE\u63A5", onClick: reconnectNow }),
          el("button", { type: "button", class: "m-btn-danger m-btn-block", text: "\u89E3\u9664\u672C\u673A\u7ED1\u5B9A", onClick: () => {
            transport?.disconnect();
            saved = null;
            persistSaved();
            state.list = null;
            state.detail = null;
            renderAuthScreen("\u5DF2\u89E3\u9664\u672C\u673A\u7ED1\u5B9A\uFF0C\u684C\u9762\u7AEF\u53EF\u540C\u65F6\u5728\u300C\u5DF2\u914D\u5BF9\u624B\u673A\u300D\u4E2D\u79FB\u9664\u8BB0\u5F55\u3002");
          } })
        ])
      ]),
      tabbar()
    ]);
    app.replaceChildren(page);
    drawBanner();
  }
  bootConnection();
})();
/*! Bundled license information:

markdown-it/dist/markdown-it.mjs:
  (*! markdown-it 15.2.1 https://github.com/markdown-it/markdown-it @license MIT *)
*/
