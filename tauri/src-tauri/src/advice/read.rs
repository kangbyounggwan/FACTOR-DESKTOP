//! Reading the spot a click or a drag ended on, through UI Automation: the
//! control there and the link it opens, the selection, the document it is
//! in, short captions of its window and the window title. A password field
//! under the pointer ends the reading with nothing. Every call is bounded
//! by the UI Automation timeouts and every text by a length; what is read
//! lives only until its review.
use super::rules::Seen;
use crate::click_watch;
use windows::Win32::{
    Foundation::{HWND, POINT},
    System::{
        Com::{CoCreateInstance, CLSCTX_INPROC_SERVER},
        Variant::VARIANT,
    },
    UI::Accessibility::{
        CUIAutomation8, IUIAutomation2, IUIAutomationCacheRequest, IUIAutomationCondition,
        IUIAutomationElement, IUIAutomationLegacyIAccessiblePattern, IUIAutomationTextPattern,
        IUIAutomationTreeWalker, IUIAutomationValuePattern, TreeScope_Descendants,
        UIA_ButtonControlTypeId, UIA_ControlTypePropertyId, UIA_DataItemControlTypeId,
        UIA_DocumentControlTypeId, UIA_EditControlTypeId, UIA_HyperlinkControlTypeId,
        UIA_ImageControlTypeId, UIA_IsOffscreenPropertyId, UIA_IsPasswordPropertyId,
        UIA_LegacyIAccessiblePatternId, UIA_ListItemControlTypeId, UIA_MenuItemControlTypeId,
        UIA_NamePropertyId, UIA_PaneControlTypeId, UIA_SplitButtonControlTypeId,
        UIA_TabItemControlTypeId, UIA_TextControlTypeId, UIA_TextPatternId,
        UIA_TreeItemControlTypeId, UIA_ValuePatternId, UIA_WindowControlTypeId, UIA_CONTROLTYPE_ID,
    },
};

const WAIT: u32 = 400;
const NAME: usize = 200;
const LINK: usize = 600;
const SELECTION: i32 = 4000;
const DOCUMENT: i32 = 6000;
const LABELS: i32 = 200;
const LABEL: usize = 120;
const LABEL_TEXT: usize = 6000;
const HOPS: usize = 12;

pub(super) fn role(control: UIA_CONTROLTYPE_ID) -> &'static str {
    match control {
        c if c == UIA_ButtonControlTypeId || c == UIA_SplitButtonControlTypeId => "button",
        c if c == UIA_MenuItemControlTypeId => "menu",
        c if c == UIA_HyperlinkControlTypeId => "link",
        c if c == UIA_ListItemControlTypeId
            || c == UIA_DataItemControlTypeId
            || c == UIA_TreeItemControlTypeId =>
        {
            "item"
        }
        c if c == UIA_TabItemControlTypeId => "tab",
        c if c == UIA_TextControlTypeId => "text",
        c if c == UIA_EditControlTypeId => "edit",
        c if c == UIA_DocumentControlTypeId => "document",
        c if c == UIA_ImageControlTypeId => "image",
        _ => "other",
    }
}
/// Text as read, with line breaks kept and other control characters gone.
fn clean(raw: &str) -> String {
    raw.replace("\r\n", "\n")
        .replace('\r', "\n")
        .chars()
        .filter(|c| !c.is_control() || matches!(c, '\n' | '\t'))
        .collect()
}
fn cut(text: &str, most: usize) -> String {
    text.chars().take(most).collect()
}

pub(super) struct Reader {
    automation: IUIAutomation2,
    walker: IUIAutomationTreeWalker,
    labels: Option<(IUIAutomationCondition, IUIAutomationCacheRequest)>,
}
impl Reader {
    /// The caller has initialised COM on this thread and drops the reader
    /// before it uninitialises COM.
    pub(super) fn open() -> Option<Self> {
        // SAFETY: plain COM calls on interfaces created here; every failure
        // is returned as None.
        unsafe {
            let automation: IUIAutomation2 =
                CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER).ok()?;
            automation.SetConnectionTimeout(WAIT).ok()?;
            automation.SetTransactionTimeout(WAIT).ok()?;
            let walker = automation.ControlViewWalker().ok()?;
            let labels = Self::caption_query(&automation);
            Some(Self {
                automation,
                walker,
                labels,
            })
        }
    }
    /// Shown, non-password captions of the kinds that carry a file name, a
    /// sender or a step: list and data items, links, buttons and texts.
    fn caption_query(
        automation: &IUIAutomation2,
    ) -> Option<(IUIAutomationCondition, IUIAutomationCacheRequest)> {
        // SAFETY: condition and cache objects are built from values owned
        // here; failures give None.
        unsafe {
            let kind = |id: UIA_CONTROLTYPE_ID| {
                automation.CreatePropertyCondition(UIA_ControlTypePropertyId, &VARIANT::from(id.0))
            };
            let mut any = kind(UIA_ListItemControlTypeId).ok()?;
            for id in [
                UIA_DataItemControlTypeId,
                UIA_HyperlinkControlTypeId,
                UIA_ButtonControlTypeId,
                UIA_SplitButtonControlTypeId,
                UIA_TextControlTypeId,
            ] {
                any = automation.CreateOrCondition(&any, &kind(id).ok()?).ok()?;
            }
            let shown = automation
                .CreatePropertyCondition(UIA_IsOffscreenPropertyId, &VARIANT::from(false))
                .ok()?;
            let open = automation
                .CreatePropertyCondition(UIA_IsPasswordPropertyId, &VARIANT::from(false))
                .ok()?;
            let both = automation.CreateAndCondition(&shown, &open).ok()?;
            let condition = automation.CreateAndCondition(&any, &both).ok()?;
            let cache = automation.CreateCacheRequest().ok()?;
            cache.AddProperty(UIA_NamePropertyId).ok()?;
            Some((condition, cache))
        }
    }

    /// What the gesture ended on, or None for a password field and for a
    /// point no element answers for.
    pub(super) fn read(&self, pt: POINT, drag: bool, root: HWND) -> Option<Seen> {
        // SAFETY: reads of the accessibility tree, each bounded by the
        // timeouts set in open().
        unsafe {
            let hit = self.automation.ElementFromPoint(pt).ok()?;
            let window = self.automation.ElementFromHandle(root).ok()?;
            if !self.inside(&hit, &window) {
                return None;
            }
            // A failed password check counts as a password.
            if hit.CurrentIsPassword().map_or(true, |p| p.as_bool()) {
                return None;
            }
            let target = self.labelled(&hit);
            let control = target.CurrentControlType().unwrap_or(UIA_CONTROLTYPE_ID(0));
            let mut seen = Seen {
                drag,
                role: role(control),
                name: cut(
                    &clean(
                        &target
                            .CurrentName()
                            .map(|n| n.to_string())
                            .unwrap_or_default(),
                    ),
                    NAME,
                ),
                ..Seen::default()
            };
            if control == UIA_HyperlinkControlTypeId {
                seen.link = Self::link(&target);
            }
            let container = self.container(&hit);
            if drag {
                seen.selection = container
                    .as_ref()
                    .and_then(|(_, text)| Self::selection(text))
                    .filter(|s| !s.trim().is_empty())
                    .or_else(|| self.focused_selection(&window))
                    .unwrap_or_default();
            } else {
                seen.document = container
                    .as_ref()
                    .filter(|(kind, _)| *kind == UIA_DocumentControlTypeId)
                    .and_then(|(_, text)| Self::document(text))
                    .unwrap_or_default();
                // Only a press that opens or runs something reads the rest
                // of the window, the open mail and its captions: a search
                // of the whole window costs the program a moment each time.
                if matches!(seen.role, "item" | "button" | "link" | "menu" | "tab") {
                    if seen.document.is_empty() {
                        seen.document = self.window_document(root).unwrap_or_default();
                    }
                    seen.labels = self.captions(root);
                }
            }
            seen.title = cut(&clean(&click_watch::caption(root)), NAME);
            Some(seen)
        }
    }

    /// A bare text or image takes the control it labels: the caption of a
    /// link, the text on a button, the line of a list item.
    unsafe fn labelled(&self, hit: &IUIAutomationElement) -> IUIAutomationElement {
        // SAFETY: tree walks on elements this thread obtained.
        unsafe {
            let bare = |e: &IUIAutomationElement| {
                let kind = e.CurrentControlType().unwrap_or(UIA_CONTROLTYPE_ID(0));
                matches!(role(kind), "text" | "image" | "other")
                    && kind != UIA_PaneControlTypeId
                    && kind != UIA_WindowControlTypeId
            };
            if !bare(hit) {
                return hit.clone();
            }
            let mut at = hit.clone();
            for _ in 0..3 {
                let Ok(parent) = self.walker.GetParentElement(&at) else {
                    break;
                };
                let kind = parent.CurrentControlType().unwrap_or(UIA_CONTROLTYPE_ID(0));
                if matches!(role(kind), "button" | "menu" | "link" | "item" | "tab") {
                    return parent;
                }
                if kind == UIA_DocumentControlTypeId
                    || kind == UIA_PaneControlTypeId
                    || kind == UIA_WindowControlTypeId
                {
                    break;
                }
                at = parent;
            }
            hit.clone()
        }
    }

    /// Where a link goes: its Value, or the value its accessibility object
    /// gives, as browsers expose the address of a link.
    unsafe fn link(element: &IUIAutomationElement) -> Option<String> {
        // SAFETY: pattern reads on an element this thread obtained.
        unsafe {
            let value = element
                .GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
                .and_then(|p| p.CurrentValue())
                .map(|v| v.to_string())
                .ok()
                .filter(|v| !v.trim().is_empty())
                .or_else(|| {
                    element
                        .GetCurrentPatternAs::<IUIAutomationLegacyIAccessiblePattern>(
                            UIA_LegacyIAccessiblePatternId,
                        )
                        .and_then(|p| p.CurrentValue())
                        .map(|v| v.to_string())
                        .ok()
                })?;
            let value = clean(value.trim());
            (!value.is_empty()).then(|| cut(&value, LINK))
        }
    }

    /// The nearest element up from the hit that holds text: a document or
    /// an edit box that is no password field, with its text pattern.
    unsafe fn container(
        &self,
        hit: &IUIAutomationElement,
    ) -> Option<(UIA_CONTROLTYPE_ID, IUIAutomationTextPattern)> {
        // SAFETY: tree walks and pattern reads on elements this thread
        // obtained.
        unsafe {
            let mut at = hit.clone();
            for _ in 0..HOPS {
                let kind = at.CurrentControlType().unwrap_or(UIA_CONTROLTYPE_ID(0));
                if kind == UIA_DocumentControlTypeId || kind == UIA_EditControlTypeId {
                    if at.CurrentIsPassword().map_or(true, |p| p.as_bool()) {
                        return None;
                    }
                    if let Ok(text) =
                        at.GetCurrentPatternAs::<IUIAutomationTextPattern>(UIA_TextPatternId)
                    {
                        return Some((kind, text));
                    }
                }
                at = self.walker.GetParentElement(&at).ok()?;
            }
            None
        }
    }

    unsafe fn selection(text: &IUIAutomationTextPattern) -> Option<String> {
        // SAFETY: range reads on a pattern this thread obtained, each with a
        // length cap.
        unsafe {
            let ranges = text.GetSelection().ok()?;
            let count = ranges.Length().ok()?.clamp(0, 4);
            let mut out = String::new();
            for at in 0..count {
                let left = SELECTION - out.chars().count() as i32;
                if left <= 0 {
                    break;
                }
                if let Ok(part) = ranges.GetElement(at).and_then(|r| r.GetText(left)) {
                    if !out.is_empty() {
                        out.push('\n');
                    }
                    out.push_str(&clean(&part.to_string()));
                }
            }
            Some(out)
        }
    }

    /// The foreground focus may be in an entirely different application.
    /// Only accept UIA elements proven to be under the allowed window.
    unsafe fn inside(&self, element: &IUIAutomationElement, window: &IUIAutomationElement) -> bool {
        let mut at = element.clone();
        // SAFETY: bounded parent walk on elements from this reader's apartment.
        unsafe {
            for _ in 0..40 {
                if self
                    .automation
                    .CompareElements(&at, window)
                    .is_ok_and(|same| same.as_bool())
                {
                    return true;
                }
                let Ok(parent) = self.walker.GetParentElement(&at) else {
                    return false;
                };
                at = parent;
            }
        }
        false
    }

    /// The selection of the focused element, for programs whose text sits
    /// in an element the pointer does not hit.
    unsafe fn focused_selection(&self, window: &IUIAutomationElement) -> Option<String> {
        // SAFETY: reads of the focused element, bounded by the timeouts.
        unsafe {
            let focused = self.automation.GetFocusedElement().ok()?;
            if !self.inside(&focused, window)
                || focused.CurrentIsPassword().map_or(true, |p| p.as_bool())
            {
                return None;
            }
            let text = focused
                .GetCurrentPatternAs::<IUIAutomationTextPattern>(UIA_TextPatternId)
                .ok()?;
            Self::selection(&text)
        }
    }

    unsafe fn document(text: &IUIAutomationTextPattern) -> Option<String> {
        // SAFETY: one capped range read on a pattern this thread obtained.
        unsafe {
            let read = text.DocumentRange().ok()?.GetText(DOCUMENT).ok()?;
            Some(clean(&read.to_string()))
        }
    }

    /// The first document of the window: the open mail of a reading pane
    /// when the click was on its line in the list.
    unsafe fn window_document(&self, root: HWND) -> Option<String> {
        // SAFETY: one bounded search under the window and one capped read.
        unsafe {
            let window = self.automation.ElementFromHandle(root).ok()?;
            let condition = self
                .automation
                .CreatePropertyCondition(
                    UIA_ControlTypePropertyId,
                    &VARIANT::from(UIA_DocumentControlTypeId.0),
                )
                .ok()?;
            let found = window.FindFirst(TreeScope_Descendants, &condition).ok()?;
            if found.CurrentIsPassword().map_or(true, |p| p.as_bool()) {
                return None;
            }
            let text = found
                .GetCurrentPatternAs::<IUIAutomationTextPattern>(UIA_TextPatternId)
                .ok()?;
            Self::document(&text)
        }
    }

    /// Short shown captions of the window, each once.
    unsafe fn captions(&self, root: HWND) -> Vec<String> {
        let Some((condition, cache)) = self.labels.as_ref() else {
            return vec![];
        };
        // SAFETY: one bounded search under the window, then reads of the
        // names it cached.
        unsafe {
            let Ok(window) = self.automation.ElementFromHandle(root) else {
                return vec![];
            };
            let Ok(found) = window.FindAllBuildCache(TreeScope_Descendants, condition, cache)
            else {
                return vec![];
            };
            let count = found.Length().unwrap_or(0).clamp(0, LABELS);
            let mut out: Vec<String> = vec![];
            let mut total = 0;
            for at in 0..count {
                let Ok(name) = found.GetElement(at).and_then(|e| e.CachedName()) else {
                    continue;
                };
                let name = clean(&name.to_string())
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ");
                let size = name.chars().count();
                if size == 0 || size > LABEL || out.contains(&name) {
                    continue;
                }
                total += size;
                if total > LABEL_TEXT {
                    break;
                }
                out.push(name);
            }
            out
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_keeps_its_lines_and_loses_control_characters() {
        assert_eq!(clean("가\r\n나\r다\u{7}라\t마"), "가\n나\n다라\t마");
        assert_eq!(cut("가나다라", 2), "가나");
    }

    #[test]
    fn controls_get_the_roles_the_rules_know() {
        assert_eq!(role(UIA_ButtonControlTypeId), "button");
        assert_eq!(role(UIA_SplitButtonControlTypeId), "button");
        assert_eq!(role(UIA_HyperlinkControlTypeId), "link");
        assert_eq!(role(UIA_DataItemControlTypeId), "item");
        assert_eq!(role(UIA_DocumentControlTypeId), "document");
        assert_eq!(role(UIA_PaneControlTypeId), "other");
    }
}
