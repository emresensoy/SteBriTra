//! Parser for the signed device messages. Byte layout: `docs/message-format.md`.

use soroban_sdk::{Bytes, Env, Vec};

use crate::Error;

pub const VERSION: u8 = 1;
pub const TYPE_ORDER: u8 = 0x01;
pub const TYPE_CONFIRM: u8 = 0x02;
pub const TYPE_ACCEPT: u8 = 0x03;
pub const HEADER_LEN: u32 = 10;
pub const MAX_ENTRIES: u32 = 8;

pub struct Header {
    pub kind: u8,
    pub device_id: u32,
    pub counter: u32,
}

pub struct OrderBody {
    pub supplier_id: u32,
    /// Item list exactly as signed: `n × (item_id, quantity)`.
    pub items: Bytes,
}

fn u8_at(m: &Bytes, i: u32) -> Result<u8, Error> {
    m.get(i).ok_or(Error::MalformedMessage)
}

fn u32_at(m: &Bytes, i: u32) -> Result<u32, Error> {
    let mut v: u32 = 0;
    for k in 0..4 {
        v = (v << 8) | u8_at(m, i + k)? as u32;
    }
    Ok(v)
}

pub fn header(m: &Bytes) -> Result<Header, Error> {
    if m.len() < HEADER_LEN || u8_at(m, 0)? != VERSION {
        return Err(Error::MalformedMessage);
    }
    Ok(Header { kind: u8_at(m, 1)?, device_id: u32_at(m, 2)?, counter: u32_at(m, 6)? })
}

pub fn order(m: &Bytes) -> Result<OrderBody, Error> {
    let supplier_id = u8_at(m, HEADER_LEN)? as u32;
    let n = u8_at(m, HEADER_LEN + 1)? as u32;
    let start = HEADER_LEN + 2;
    if n == 0 || n > MAX_ENTRIES || m.len() != start + 2 * n {
        return Err(Error::MalformedMessage);
    }
    for k in 0..n {
        if u8_at(m, start + 2 * k + 1)? == 0 {
            return Err(Error::MalformedMessage); // zero quantity
        }
    }
    Ok(OrderBody { supplier_id, items: m.slice(start..) })
}

pub fn confirmation(env: &Env, m: &Bytes) -> Result<Vec<u32>, Error> {
    let n = u8_at(m, HEADER_LEN)? as u32;
    let start = HEADER_LEN + 1;
    if n == 0 || n > MAX_ENTRIES || m.len() != start + 4 * n {
        return Err(Error::MalformedMessage);
    }
    let mut refs = Vec::new(env);
    for k in 0..n {
        let r = u32_at(m, start + 4 * k)?;
        if refs.contains(r) {
            return Err(Error::MalformedMessage);
        }
        refs.push_back(r);
    }
    Ok(refs)
}

/// Supplier card's acceptance: `supplier_id`, then the accepted order references.
pub fn acceptance(env: &Env, m: &Bytes) -> Result<(u32, Vec<u32>), Error> {
    let supplier_id = u8_at(m, HEADER_LEN)? as u32;
    let n = u8_at(m, HEADER_LEN + 1)? as u32;
    let start = HEADER_LEN + 2;
    if n == 0 || n > MAX_ENTRIES || m.len() != start + 4 * n {
        return Err(Error::MalformedMessage);
    }
    let mut refs = Vec::new(env);
    for k in 0..n {
        let r = u32_at(m, start + 4 * k)?;
        if refs.contains(r) {
            return Err(Error::MalformedMessage);
        }
        refs.push_back(r);
    }
    Ok((supplier_id, refs))
}
