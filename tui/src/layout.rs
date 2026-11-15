//! The split tree of one tab.

use ratatui::layout::Rect;

use crate::server::PaneId;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Dir {
    /// New pane to the right.
    Right,
    /// New pane below.
    Down,
}

pub enum Node {
    Leaf(PaneId),
    Split { dir: Dir, ratio: f32, a: Box<Node>, b: Box<Node> },
}

fn split_rect(area: Rect, dir: Dir, ratio: f32) -> (Rect, Rect) {
    match dir {
        Dir::Right => {
            let w = ((area.width as f32 * ratio).round() as u16).clamp(1, area.width.saturating_sub(1).max(1));
            (Rect { width: w, ..area }, Rect { x: area.x + w, width: area.width - w, ..area })
        }
        Dir::Down => {
            let h = ((area.height as f32 * ratio).round() as u16).clamp(1, area.height.saturating_sub(1).max(1));
            (Rect { height: h, ..area }, Rect { y: area.y + h, height: area.height - h, ..area })
        }
    }
}

impl Node {
    pub fn rects(&self, area: Rect, out: &mut Vec<(PaneId, Rect)>) {
        match self {
            Node::Leaf(id) => out.push((*id, area)),
            Node::Split { dir, ratio, a, b } => {
                let (ra, rb) = split_rect(area, *dir, *ratio);
                a.rects(ra, out);
                b.rects(rb, out);
            }
        }
    }

    pub fn panes(&self) -> Vec<PaneId> {
        let mut out = Vec::new();
        self.rects(Rect::new(0, 0, 100, 100), &mut out);
        out.into_iter().map(|(id, _)| id).collect()
    }

    /// Puts `new` beside `target`; false when `target` is not in this tree.
    pub fn split(&mut self, target: PaneId, new: PaneId, dir: Dir) -> bool {
        match self {
            Node::Leaf(id) if *id == target => {
                *self = Node::Split { dir, ratio: 0.5, a: Box::new(Node::Leaf(target)), b: Box::new(Node::Leaf(new)) };
                true
            }
            Node::Leaf(_) => false,
            Node::Split { a, b, .. } => a.split(target, new, dir) || b.split(target, new, dir),
        }
    }

    /// The tree without `target`; None when nothing is left.
    pub fn remove(self, target: PaneId) -> Option<Node> {
        match self {
            Node::Leaf(id) if id == target => None,
            leaf @ Node::Leaf(_) => Some(leaf),
            Node::Split { dir, ratio, a, b } => match (a.remove(target), b.remove(target)) {
                (Some(a), Some(b)) => Some(Node::Split { dir, ratio, a: Box::new(a), b: Box::new(b) }),
                (Some(n), None) | (None, Some(n)) => Some(n),
                (None, None) => None,
            },
        }
    }

    fn contains(&self, target: PaneId) -> bool {
        match self {
            Node::Leaf(id) => *id == target,
            Node::Split { a, b, .. } => a.contains(target) || b.contains(target),
        }
    }

    /// Moves the nearest split along `dir` that holds `target`; `grow` widens the side `target` is on.
    pub fn resize(&mut self, target: PaneId, dir: Dir, grow: bool) -> bool {
        let Node::Split { dir: d, ratio, a, b } = self else { return false };
        let in_a = a.contains(target);
        let child = if in_a { a.as_mut() } else { b.as_mut() };
        if child.resize(target, dir, grow) {
            return true;
        }
        if *d != dir || !(in_a || b.contains(target)) {
            return false;
        }
        let step = if grow == in_a { 0.05 } else { -0.05 };
        *ratio = (*ratio + step).clamp(0.1, 0.9);
        true
    }
}

#[derive(Clone, Copy)]
pub enum Toward {
    Left,
    Right,
    Up,
    Down,
}

/// The pane next to `from` in the given direction, preferring the one most in line with it.
pub fn neighbor(rects: &[(PaneId, Rect)], from: PaneId, toward: Toward) -> Option<PaneId> {
    let (_, f) = rects.iter().find(|(id, _)| *id == from)?;
    let overlap = |a0: u16, a1: u16, b0: u16, b1: u16| a1.min(b1).saturating_sub(a0.max(b0));
    rects
        .iter()
        .filter(|(id, _)| *id != from)
        .filter_map(|(id, r)| {
            let (gap, shared) = match toward {
                Toward::Left if r.right() <= f.x => (f.x - r.right(), overlap(f.y, f.bottom(), r.y, r.bottom())),
                Toward::Right if r.x >= f.right() => (r.x - f.right(), overlap(f.y, f.bottom(), r.y, r.bottom())),
                Toward::Up if r.bottom() <= f.y => (f.y - r.bottom(), overlap(f.x, f.right(), r.x, r.right())),
                Toward::Down if r.y >= f.bottom() => (r.y - f.bottom(), overlap(f.x, f.right(), r.x, r.right())),
                _ => return None,
            };
            (shared > 0).then_some((gap, std::cmp::Reverse(shared), *id))
        })
        .min()
        .map(|(_, _, id)| id)
}
