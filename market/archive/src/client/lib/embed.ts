type EmbedCategory = "social" | "video" | "audio" | "interactive";

export interface ResolvedEmbed {
  readonly provider: string;
  readonly category: EmbedCategory;
  readonly embedUrl: string;
  readonly defaultHeight: number;
  readonly aspect?: "16/9" | "16/10";
}

function parseHttpUrl(rawUrl: string): URL | null {
  const trimmed = rawUrl.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed : null;
  } catch {
    return null;
  }
}

export function resolveEmbed(rawUrl: string, dark = false): ResolvedEmbed | null {
  const url = parseHttpUrl(rawUrl);
  if (!url) return null;
  const host = url.hostname
    .toLowerCase()
    .replace(/^www\./, "")
    .replace(/^m\./, "");
  const path = url.pathname;

  if (host === "x.com" || host === "twitter.com") {
    const tweetMatch = /^\/(?:i\/web|[^/]+)\/status(?:es)?\/(\d+)/i.exec(path);
    const tweetId = tweetMatch?.[1];
    if (tweetId) {
      const theme = dark ? "dark" : "light";
      return {
        provider: "X",
        category: "social",
        embedUrl: `https://platform.twitter.com/embed/Tweet.html?id=${tweetId}&dnt=true&frame=false&hideCard=false&hideThread=false&theme=${theme}`,
        defaultHeight: 460,
      };
    }
    return null;
  }

  if (host === "bsky.app") {
    const bskyMatch = /^\/profile\/([^/]+)\/post\/([a-z0-9]+)/i.exec(path);
    const actor = bskyMatch?.[1];
    const rkey = bskyMatch?.[2];
    if (actor && rkey) {
      const colorMode = dark ? "dark" : "light";
      return {
        provider: "Bluesky",
        category: "social",
        embedUrl: `https://embed.bsky.app/embed/${encodeURIComponent(actor)}/app.bsky.feed.post/${encodeURIComponent(rkey)}?colorMode=${colorMode}`,
        defaultHeight: 340,
      };
    }
    return null;
  }

  if (host === "instagram.com") {
    const igMatch = /^\/(?:[^/]+\/)?(p|reel|reels|tv)\/([A-Za-z0-9_-]+)/.exec(path);
    const rawKind = igMatch?.[1];
    const shortcode = igMatch?.[2];
    if (rawKind && shortcode) {
      const kind = rawKind === "reels" ? "reel" : rawKind;
      return {
        provider: "Instagram",
        category: "social",
        embedUrl: `https://www.instagram.com/${kind}/${encodeURIComponent(shortcode)}/embed/captioned/`,
        defaultHeight: 540,
      };
    }
    return null;
  }

  if (host === "threads.net" || host === "threads.com") {
    const threadsMatch = /^\/@([A-Za-z0-9._]+)\/post\/([A-Za-z0-9_-]+)/.exec(path);
    const username = threadsMatch?.[1];
    const postId = threadsMatch?.[2];
    if (username && postId) {
      return {
        provider: "Threads",
        category: "social",
        embedUrl: `https://www.threads.net/@${encodeURIComponent(username)}/post/${encodeURIComponent(postId)}/embed`,
        defaultHeight: 380,
      };
    }
    return null;
  }

  if (host === "facebook.com" || host === "fb.watch") {
    const isVideo = host === "fb.watch" || /^\/(?:watch|reel|[^/]+\/videos)\b/i.test(path);
    const isPost = isVideo || /^\/(?:[^/]+\/posts\/|permalink\.php\b|story\.php\b|share\/p\/|photo(?:\.php)?\b)/i.test(path);
    if (isPost) {
      const plugin = isVideo ? "video.php" : "post.php";
      return {
        provider: "Facebook",
        category: "social",
        embedUrl: `https://www.facebook.com/plugins/${plugin}?href=${encodeURIComponent(url.toString())}&show_text=true&width=500`,
        defaultHeight: 480,
      };
    }
    return null;
  }

  if (host === "youtube.com" || host === "youtu.be" || host === "youtube-nocookie.com") {
    let videoId = "";
    if (host === "youtu.be") {
      videoId = path.split("/").filter(Boolean)[0] ?? "";
    } else if (path === "/watch") {
      videoId = url.searchParams.get("v") ?? "";
    } else {
      const ytMatch = /^\/(?:embed|shorts|live)\/([A-Za-z0-9_-]{6,})/.exec(path);
      videoId = ytMatch?.[1] ?? "";
    }
    if (/^[A-Za-z0-9_-]{6,20}$/.test(videoId)) {
      return {
        provider: "YouTube",
        category: "video",
        embedUrl: `https://www.youtube-nocookie.com/embed/${videoId}`,
        defaultHeight: 360,
        aspect: "16/9",
      };
    }
    return null;
  }

  if (host === "vimeo.com" || host === "player.vimeo.com") {
    const vimeoMatch = /^\/(?:video\/)?(\d+)/.exec(path);
    const videoId = vimeoMatch?.[1];
    if (videoId) {
      return {
        provider: "Vimeo",
        category: "video",
        embedUrl: `https://player.vimeo.com/video/${videoId}`,
        defaultHeight: 360,
        aspect: "16/9",
      };
    }
    return null;
  }

  if (host === "loom.com") {
    const loomMatch = /^\/(?:share|embed)\/([a-f0-9]{16,64})/i.exec(path);
    const loomId = loomMatch?.[1];
    if (loomId) {
      return {
        provider: "Loom",
        category: "video",
        embedUrl: `https://www.loom.com/embed/${loomId}`,
        defaultHeight: 360,
        aspect: "16/9",
      };
    }
    return null;
  }

  if (host === "open.spotify.com") {
    const spMatch = /^\/(?:intl-[a-z-]+\/)?(track|album|playlist|episode|show)\/([A-Za-z0-9]+)/i.exec(path);
    const kind = spMatch?.[1]?.toLowerCase();
    const spId = spMatch?.[2];
    if (kind && spId) {
      return {
        provider: "Spotify",
        category: "audio",
        embedUrl: `https://open.spotify.com/embed/${kind}/${spId}`,
        defaultHeight: kind === "track" ? 152 : 232,
      };
    }
    return null;
  }

  if (host === "soundcloud.com") {
    const segments = path.split("/").filter(Boolean);
    if (segments.length >= 2 && segments[0] !== "discover" && segments[0] !== "search") {
      return {
        provider: "SoundCloud",
        category: "audio",
        embedUrl: `https://w.soundcloud.com/player/?url=${encodeURIComponent(url.toString())}&visual=true`,
        defaultHeight: 166,
      };
    }
    return null;
  }

  if (host === "codepen.io") {
    const penMatch = /^\/([^/]+)\/(?:pen|full|details)\/([A-Za-z0-9]+)/i.exec(path);
    const user = penMatch?.[1];
    const penId = penMatch?.[2];
    if (user && penId) {
      return {
        provider: "CodePen",
        category: "interactive",
        embedUrl: `https://codepen.io/${encodeURIComponent(user)}/embed/${encodeURIComponent(penId)}?default-tab=result`,
        defaultHeight: 420,
        aspect: "16/10",
      };
    }
    return null;
  }

  if (host === "figma.com") {
    if (/^\/(?:file|design|proto|board)\//i.test(path)) {
      return {
        provider: "Figma",
        category: "interactive",
        embedUrl: `https://www.figma.com/embed?embed_host=share&url=${encodeURIComponent(url.toString())}`,
        defaultHeight: 420,
        aspect: "16/10",
      };
    }
  }

  return null;
}
