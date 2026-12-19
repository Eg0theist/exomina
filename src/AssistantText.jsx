import React from 'react';
import Markdown from './Markdown.jsx';
import { QuestionCard } from './QuestionCards.jsx';
import InlineWidget from './InlineWidget.jsx';
import { findTextQuestions, textQuestionGroup } from '../desktop/text-questions.mjs';
import { findInlineWidgets } from '../desktop/inline-widgets.mjs';

/** Recover only primary assistant prose, never user text, tool results, quotes,
 * helper contributions or reasoning. Answers still need an explicit submission. */
export default function AssistantText({ text, message, stepId = 'content', mark, onLink, onAnswer, streaming = false }) {
  const source = typeof text === 'string' ? text : String(text ?? '');
  if (!source) return null;
  const isAssistant = message?.role === 'assistant';
  const questions = onAnswer && isAssistant ? findTextQuestions(source) : [];
  const widgets = isAssistant
    ? findInlineWidgets(source).filter(widget => widget.closed || streaming)
    : [];

  const items = [];
  for (const question of questions) {
    const group = textQuestionGroup(message, stepId, question);
    if (group) items.push({ kind: 'question', start: question.start, end: question.end, group });
  }
  for (const widget of widgets) {
    items.push({ kind: 'widget', start: widget.start, end: widget.end, widget });
  }
  items.sort((a, b) => a.start - b.start);

  const parts = [];
  let cursor = 0;
  const prose = (end, key) => {
    const start = cursor, value = source.slice(start, end); cursor = end;
    if (value) parts.push(<Markdown key={key} text={value} mark={mark ? (value, at) => mark(value, start + at) : undefined} onLink={onLink} />);
  };
  for (const item of items) {
    if (item.start < cursor) continue;
    prose(item.start, 'before:' + item.start);
    if (item.kind === 'question') {
      const { group } = item;
      parts.push(<div className="text-question" key={group.id}><QuestionCard group={group} inlineOnly onAnswer={(id, answers) => onAnswer(id, answers, group.source)} /></div>);
    } else {
      const { widget } = item;
      parts.push(
        <InlineWidget
          key={'widget:' + widget.start}
          code={widget.code}
          codeStart={widget.codeStart}
          title={widget.title}
          closed={widget.closed}
          oversized={widget.oversized}
          streaming={streaming}
          mark={mark}
        />
      );
    }
    cursor = item.end;
  }
  prose(source.length, 'tail');
  return parts;
}
