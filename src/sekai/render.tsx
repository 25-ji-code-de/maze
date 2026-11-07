/*
 * Nightcord Relay - 第三方客户端（Expo）
 * Copyright (C) 2026 The 25-ji-code-de Team
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * SEKAiv2 渲染层。网页端的 renderSekaiTokenV2 依赖 DOM，这里用 RN 组件重写；
 * 分词仍然共用 tokenize.ts（与网页端逐行等价、有差分测试）。
 *
 * 结构上的关键一点：RN 不能把 <View> 塞进 <Text>，所以一条消息要拆成
 * 「行内片段」和「块级元素」两类兄弟节点：
 *   行内：文字、mention、format/color/truecolor、行内剧透、markdown
 *   块级：图片、贴纸、文件、音频、链接卡、回复、代码块
 * 一路扫描 token，遇到块级就把手里攒的行内片段封成一个 <Text>。
 */

import { Image as ExpoImage } from 'expo-image';
import { type ReactNode, useMemo, useState } from 'react';
import {
  Linking,
  type StyleProp,
  StyleSheet,
  Text,
  type TextStyle,
  useWindowDimensions,
  View,
} from 'react-native';
import { color, font, rgb, space, text } from '../ui/theme';
import { SekaiCode } from './components/SekaiCode';
import { SekaiEmbed } from './components/SekaiEmbed';
import { SekaiAudioCard, SekaiFiles } from './components/SekaiFiles';
import { SekaiImage } from './components/SekaiImage';
import { SekaiReply, type ReplyLookup } from './components/SekaiReply';
import { SekaiStamp } from './components/SekaiStamp';
import { textColor } from './color';
import { groupTokens, singleStampIndex } from './group';
import { type BlockNode, parseMarkdown, plainTextOf } from './markdown';
import { type Sticker, peekIndex, resolveBracket } from './stickers';
import { descBool, resolveResource } from './resolve';
import { type SekaiToken, type Token, tokenize } from './tokenize';

/**
 * 渲染器自己那几个颜色。上游把它们写在 css/renderer.css 里，没有进
 * vendor/sekai-design 的语义契约（那是界面骨架的 token 表），所以照抄数值。
 */
const RENDERER = {
  /** .sekai-mention */
  mentionUserText: '#d4c8ff',
  /** .sekai-mention-ai */
  mentionAiText: '#ffb48a',
  /** .sekai-mention-all */
  mentionAllText: '#fecaca',
  mentionAllFill: [239, 68, 68] as const,
  /** .sekai-mention-role */
  mentionRoleText: '#bae6fd',
  /** .sekai-link-inline */
  inlineLink: '#88b3f5',
  /** .sekai-spoiler 的遮布 */
  spoilerVeil: '#2a2635',
};

// --- 行内 ---------------------------------------------------------------

/**
 * 剧透片段：没揭开之前**用原文本身当遮罩**——字色和底色一样，等于看不见，
 * 但宽度就是原文的宽度。这样和网页端一致：竖排的短词不会被拉成一条长条。
 *
 * 试过两条更"聪明"的路，真机上都漏字：`color: transparent` 会被外层正文的
 * 颜色盖回，`opacity: 0` 对嵌套 <Text> 不生效（嵌套文本是 attributed string
 * 的 span，只认字符级样式）。同色字则是纯字符级写法，一定生效。
 */
function Spoiler({ text, render }: { text: string; render: () => ReactNode }) {
  const [revealed, setRevealed] = useState(false);
  return (
    <Text
      style={revealed ? styles.spoilerRevealed : styles.spoilerHidden}
      onPress={() => setRevealed((previous) => !previous)}
      suppressHighlighting
    >
      {revealed ? render() : text}
    </Text>
  );
}

/**
 * 行内贴纸：`[分类_中文名]` 出现在句子中间时用这个。
 * 尺寸比单贴纸小，跟文字排在一行。
 */
function InlineSticker({ sticker, size }: { sticker: Sticker; size: number }) {
  return (
    <ExpoImage
      source={sticker.url}
      style={{ width: size, height: size }}
      contentFit="contain"
      cachePolicy="memory-disk"
      recyclingKey={sticker.code}
      accessibilityLabel={sticker.label}
    />
  );
}

/** 整条消息只有一个贴纸时放大显示（与网页端 sticker-fixed 的行为一致）。 */
function StickerBlock({ sticker, size }: { sticker: Sticker; size: number }) {
  return (
    <View style={styles.stickerBlock}>
      <ExpoImage
        source={sticker.url}
        style={{ width: size, height: size }}
        contentFit="contain"
        cachePolicy="memory-disk"
        recyclingKey={sticker.code}
        accessibilityLabel={sticker.label}
      />
    </View>
  );
}

const BRACKET = /\[([^\]]+)\]/g;

/** 把一段纯文本按 `[...]` 切开，能解析成贴纸的换成图片，其余保持文字。 */
function splitStickers(value: string, keyPrefix: string, size: number): ReactNode[] {
  const index = peekIndex();
  if (!index.all.length || !value.includes('[')) return [value];

  const out: ReactNode[] = [];
  let cursor = 0;
  BRACKET.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = BRACKET.exec(value)) !== null) {
    const sticker = resolveBracket(match[1], index);
    if (!sticker) continue; // 不是贴纸：整段留着当文字
    if (match.index > cursor) out.push(value.slice(cursor, match.index));
    out.push(<InlineSticker key={`${keyPrefix}-st-${match.index}`} sticker={sticker} size={size} />);
    cursor = match.index + match[0].length;
  }
  if (!out.length) return [value];
  if (cursor < value.length) out.push(value.slice(cursor));
  return out;
}

function openUrl(url: string): void {
  if (!/^https?:\/\//i.test(url)) return;
  void Linking.openURL(url).catch(() => undefined);
}

function renderNodes(nodes: BlockNode[], keyPrefix: string, inlineStickerSize: number): ReactNode[] {
  return nodes.map((node, index) => {
    const key = `${keyPrefix}-${index}`;
    switch (node.type) {
      case 'text':
        return <Text key={key}>{splitStickers(node.value, key, inlineStickerSize)}</Text>;
      case 'break':
        return <Text key={key}>{'\n'}</Text>;
      case 'code':
        return (
          <Text key={key} style={styles.inlineCode}>
            {node.value}
          </Text>
        );
      case 'link':
        return (
          <Text key={key} style={styles.inlineLink} onPress={() => openUrl(node.value)}>
            {node.value}
          </Text>
        );
      case 'bold':
        return (
          <Text key={key} style={styles.bold}>
            {renderNodes(node.children, key, inlineStickerSize)}
          </Text>
        );
      case 'italic':
        return (
          <Text key={key} style={styles.italic}>
            {renderNodes(node.children, key, inlineStickerSize)}
          </Text>
        );
      case 'strike':
        return (
          <Text key={key} style={styles.strike}>
            {renderNodes(node.children, key, inlineStickerSize)}
          </Text>
        );
      case 'spoiler':
        return (
          <Spoiler
            key={key}
            text={plainTextOf([node])}
            render={() => renderNodes(node.children, key, inlineStickerSize)}
          />
        );
      case 'quote':
        // RN 里没法在 <Text> 中放块级引用，退一行式：竖线 + 斜体次要色
        return (
          <Text key={key} style={styles.quote}>
            {'▏ '}
            {renderNodes(node.children, key, inlineStickerSize)}
          </Text>
        );
      default:
        return null;
    }
  });
}

function inlineNodesOf(value: string, keyPrefix: string, size: number): ReactNode[] {
  return renderNodes(parseMarkdown(value), keyPrefix, size);
}

/** `<color=…>` 的文字样式：补光后的颜色 + 一圈同色微光（上游 renderColor）。 */
function colorStyle(raw: string, preserve: boolean): TextStyle {
  const hex = textColor(raw, preserve);
  return {
    color: hex,
    textShadowColor: `${hex}66`,
    textShadowRadius: 5,
    fontWeight: preserve ? '600' : '500',
  };
}

function renderMention(sekai: SekaiToken, key: string) {
  const type = (sekai.desc.type || 'user').toLowerCase();
  const display = sekai.desc.display || sekai.payload || type;
  if (type === 'all') {
    return (
      <Text
        key={key}
        style={[
          styles.mention,
          {
            backgroundColor: rgb(RENDERER.mentionAllFill, 0.25),
            color: RENDERER.mentionAllText,
            fontWeight: '700',
          },
        ]}
      >
        @everyone
      </Text>
    );
  }
  if (type === 'ai') {
    return (
      <Text
        key={key}
        style={[styles.mention, { backgroundColor: rgb(color.signal, 0.22), color: RENDERER.mentionAiText }]}
      >
        {`@${display}`}
      </Text>
    );
  }
  if (type === 'role') {
    return (
      <Text
        key={key}
        style={[styles.mention, { backgroundColor: rgb(color.info, 0.22), color: RENDERER.mentionRoleText }]}
      >
        {`@${display}`}
      </Text>
    );
  }
  return (
    <Text
      key={key}
      style={[styles.mention, { backgroundColor: rgb(color.accent, 0.28), color: RENDERER.mentionUserText }]}
    >
      {`@${display}`}
    </Text>
  );
}

/** `format` / `color` / `truecolor`：payload 是纯文本，上游也不在里面解析 markdown。 */
function renderFormatted(sekai: SekaiToken, key: string) {
  const content = sekai.payload;
  if (sekai.sekaiType === 'color' || sekai.sekaiType === 'truecolor') {
    // v1 的 [color:#rrggbb|正文]：颜色是 payload，正文在 metadata[0]
    const body = sekai.metadata[0] ?? content;
    const preserve = sekai.sekaiType === 'truecolor';
    return (
      <Text key={key} style={colorStyle(content, preserve)}>
        {body}
      </Text>
    );
  }

  const spoiler = descBool(sekai.desc, 'spoiler');
  const preserve = descBool(sekai.desc, 'preserve');
  const inner = () =>
    sekai.desc.color ? (
      <Text style={colorStyle(sekai.desc.color, preserve)}>{content}</Text>
    ) : (
      <Text>{content}</Text>
    );
  return spoiler ? (
    <Spoiler key={key} text={content} render={inner} />
  ) : (
    <Text key={key}>{inner()}</Text>
  );
}

function renderInlineToken(token: Token, index: number, inlineStickerSize: number): ReactNode {
  if (token.type === 'text') return inlineNodesOf(token.content, `text-${index}`, inlineStickerSize);
  const sekai = token as SekaiToken;
  const key = `tok-${index}`;

  switch (sekai.sekaiType) {
    case 'mention':
      return renderMention(sekai, key);
    case 'format':
    case 'color':
    case 'truecolor':
      return renderFormatted(sekai, key);
    case 'code':
      // v1 的 code 是块级（走 block），这里只剩理论上不该出现的行内形态
      return (
        <Text key={key} style={styles.inlineCode}>
          {sekai.payload}
        </Text>
      );
    default:
      // 保留字 signal 与未知类型 / X-* 一律原样显示（规范 §10.2）
      return <Text key={key}>{sekai.raw}</Text>;
  }
}

// --- 块级 ---------------------------------------------------------------

type BlockContext = {
  /** 回复卡反查被回复的那条消息 */
  lookup?: ReplyLookup;
  /** 点回复卡跳到那条消息 */
  onJumpTo?: (ts: number) => void;
};

function renderBlock(token: SekaiToken, index: number, single: boolean, ctx: BlockContext) {
  const key = `block-${index}`;
  const v1 = token.version === 1;
  const meta = token.metadata;

  switch (token.sekaiType) {
    case 'image':
    case 'img': {
      // v1 的说明文字在 metadata[0]
      const desc = v1 ? { ...token.desc, alt: meta[0] ?? '' } : token.desc;
      return <SekaiImage key={key} payload={token.payload} desc={desc} />;
    }
    case 'stamp':
    case 'sticker':
      return <SekaiStamp key={key} payload={token.payload} desc={token.desc} single={single} />;
    case 'files':
    case 'file':
      return v1 ? (
        <SekaiFiles
          key={key}
          payload={token.payload}
          desc={{ name: meta[0] ?? 'file', size: meta[1] ?? '' }}
        />
      ) : (
        <SekaiFiles key={key} payload={token.payload} desc={token.desc} />
      );
    case 'audio':
    case 'music':
      // v1 是 [music:url|标题|艺人|时长]
      return (
        <SekaiAudioCard
          key={key}
          url={resolveResource(token.payload, 'file')}
          title={meta[0] || '音频'}
          artist={meta[1] || ''}
          duration={meta[2]}
        />
      );
    case 'embed':
      return <SekaiEmbed key={key} payload={token.payload} desc={token.desc} />;
    case 'link':
      return (
        <SekaiEmbed
          key={key}
          payload={token.payload}
          desc={{ title: meta[0] ?? '', desc: meta[1] ?? '' }}
        />
      );
    case 'reply':
      return (
        <SekaiReply key={key} payload={token.payload} lookup={ctx.lookup} onJumpTo={ctx.onJumpTo} />
      );
    case 're':
      return (
        <SekaiReply
          key={key}
          payload={token.payload}
          preview={meta[0]}
          lookup={ctx.lookup}
          onJumpTo={ctx.onJumpTo}
        />
      );
    case 'code': {
      // v1 是 [code:lang|正文]；正文缺省时上游把 lang 当正文用
      const body = v1 ? meta[0] ?? '' : token.payload;
      const lang = v1 ? (body ? token.payload || 'plain' : 'plain') : token.desc.lang || 'plain';
      return <SekaiCode key={key} payload={body || token.payload} desc={{ ...token.desc, lang }} />;
    }
    default:
      // 未知类型 / X-* 按规范 §10.2 原样显示
      return (
        <Text key={key} style={styles.placeholder}>
          {token.raw}
        </Text>
      );
  }
}

/**
 * 一条消息的正文。`style` 只管文字（块级元素自己管外观）。
 */
export function SekaiBody({
  body,
  style,
  lookup,
  onJumpTo,
}: {
  body: string;
  style?: StyleProp<TextStyle>;
  lookup?: ReplyLookup;
  onJumpTo?: (ts: number) => void;
}) {
  const { width } = useWindowDimensions();
  // 行内贴纸跟着文字走，单贴纸放大；窄屏用网页端那一档小尺寸
  const inlineSize = width <= 480 ? 48 : 60;
  const singleSize = width <= 480 ? 84 : 120;

  const tokens = useMemo(() => tokenize(body), [body]);
  const single = useMemo(() => singleStampIndex(tokens) !== null, [tokens]);
  const groups = useMemo(() => groupTokens(tokens), [tokens]);

  // 整条消息就是一个 `[分类_中文名]` 时，按单贴纸放大显示
  const singleBracket = useMemo(() => {
    const trimmed = body.trim();
    const match = /^\[([^\]]+)\]$/.exec(trimmed);
    return match ? resolveBracket(match[1], peekIndex()) : null;
  }, [body]);

  if (singleBracket) return <StickerBlock sticker={singleBracket} size={singleSize} />;

  return (
    <View style={styles.container}>
      {groups.map((group, index) =>
        group.kind === 'inline' ? (
          <Text key={`g-${index}`} style={style}>
            {group.tokens.map((token, index) => renderInlineToken(token, index, inlineSize))}
          </Text>
        ) : (
          renderBlock(group.token, index, single, { lookup, onJumpTo })
        ),
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flexShrink: 1 },
  bold: { fontWeight: '700' },
  italic: { fontStyle: 'italic' },
  strike: { textDecorationLine: 'line-through' },
  inlineCode: {
    fontFamily: font.mono,
    backgroundColor: rgb(color.surfaceSunken, 0.9),
    borderRadius: 4,
  },
  inlineLink: {
    color: RENDERER.inlineLink,
    textDecorationLine: 'underline',
    textDecorationColor: rgb(color.info, 0.35),
  },
  quote: { color: rgb(color.fgMuted), fontStyle: 'italic' },
  mention: { fontWeight: '600', borderRadius: 4, paddingHorizontal: 4 },
  spoilerHidden: {
    backgroundColor: RENDERER.spoilerVeil,
    // 字色 = 底色：宽度保留、内容不可见。别改成 transparent，会被外层正文盖回来
    color: RENDERER.spoilerVeil,
    borderRadius: 4,
    paddingHorizontal: 3,
  },
  spoilerRevealed: {
    backgroundColor: rgb(color.accent, 0.15),
    borderRadius: 4,
    paddingHorizontal: 3,
  },
  stickerBlock: { alignSelf: 'flex-start', marginVertical: space.xs },
  placeholder: { color: rgb(color.fgMuted), fontSize: text.lg, marginVertical: space.xxs },
});
