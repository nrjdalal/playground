// Experiment: run-slot.sh's gauges (CPU idle share, swap-ins a second, disk0 transfers and MB a second) read from the kernel's own counters,
// as a delta against the last reading kept in a state file, so a look takes no top, vm_stat or iostat and waits no second
#![allow(deprecated)]

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use core_foundation::base::{CFType, TCFType};
use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
use core_foundation::number::CFNumber;
use core_foundation::string::CFString;
use io_kit_sys::types::io_iterator_t;
use io_kit_sys::*;

#[derive(Clone, Copy, Debug)]
struct Counters {
    at_ns: u128,
    busy: u64,
    idle: u64,
    swapins: u64,
    ops: u64,
    bytes: u64,
}

fn cpu_ticks() -> (u64, u64) {
    let mut info: libc::host_cpu_load_info = unsafe { std::mem::zeroed() };
    let mut count = libc::HOST_CPU_LOAD_INFO_COUNT;
    let rc = unsafe {
        libc::host_statistics(libc::mach_host_self(), libc::HOST_CPU_LOAD_INFO, &mut info as *mut _ as *mut i32, &mut count)
    };
    assert_eq!(rc, 0, "host_statistics");
    let t = info.cpu_ticks;
    let idle = t[libc::CPU_STATE_IDLE as usize] as u64;
    let busy = t[libc::CPU_STATE_USER as usize] as u64 + t[libc::CPU_STATE_SYSTEM as usize] as u64 + t[libc::CPU_STATE_NICE as usize] as u64;
    (busy, idle)
}

fn swapins() -> u64 {
    let mut info: libc::vm_statistics64 = unsafe { std::mem::zeroed() };
    let mut count = libc::HOST_VM_INFO64_COUNT;
    let rc = unsafe {
        libc::host_statistics64(libc::mach_host_self(), libc::HOST_VM_INFO64, &mut info as *mut _ as *mut i32, &mut count)
    };
    assert_eq!(rc, 0, "host_statistics64");
    info.swapins
}

// disk0's whole-life operations and bytes, read and written, from its IOBlockStorageDriver's Statistics (what iostat reads)
fn disk() -> (u64, u64) {
    let mut ops = 0u64;
    let mut bytes = 0u64;
    unsafe {
        let matching = IOServiceMatching(b"IOBlockStorageDriver\0".as_ptr() as *const i8);
        let mut iter: io_iterator_t = 0;
        if IOServiceGetMatchingServices(kIOMasterPortDefault, matching, &mut iter) != 0 {
            return (0, 0);
        }
        let stats_key = CFString::from_static_string("Statistics");
        loop {
            let entry = IOIteratorNext(iter);
            if entry == 0 {
                break;
            }
            let mut props: core_foundation::dictionary::CFMutableDictionaryRef = std::ptr::null_mut();
            if IORegistryEntryCreateCFProperties(entry, &mut props, core_foundation::base::kCFAllocatorDefault, 0) == 0 && !props.is_null() {
                let dict: CFDictionary<CFString, CFType> = CFDictionary::wrap_under_create_rule(props as CFDictionaryRef);
                if let Some(stats) = dict.find(&stats_key) {
                    if let Some(stats) = stats.downcast::<CFDictionary>() {
                        let stats: CFDictionary<CFString, CFType> = CFDictionary::wrap_under_get_rule(stats.as_concrete_TypeRef());
                        let get = |k: &'static str| -> u64 {
                            stats.find(&CFString::from_static_string(k)).and_then(|v| v.downcast::<CFNumber>()).and_then(|n| n.to_i64()).unwrap_or(0) as u64
                        };
                        ops += get("Operations (Read)") + get("Operations (Write)");
                        bytes += get("Bytes (Read)") + get("Bytes (Write)");
                    }
                }
            }
            IOObjectRelease(entry);
        }
        IOObjectRelease(iter);
    }
    (ops, bytes)
}

fn read() -> Counters {
    let (busy, idle) = cpu_ticks();
    let (ops, bytes) = disk();
    Counters { at_ns: SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos(), busy, idle, swapins: swapins(), ops, bytes }
}

fn parse(line: &str) -> Option<Counters> {
    let v: Vec<u128> = line.split_whitespace().filter_map(|s| s.parse().ok()).collect();
    (v.len() == 6).then(|| Counters { at_ns: v[0], busy: v[1] as u64, idle: v[2] as u64, swapins: v[3] as u64, ops: v[4] as u64, bytes: v[5] as u64 })
}

fn main() {
    let mut args = std::env::args().skip(1);
    let state = args.next().expect("usage: gauges <state file> [max age s, default 60] [first interval ms, default 1000]");
    let max_age: u128 = args.next().and_then(|s| s.parse().ok()).unwrap_or(60);
    let interval: u64 = args.next().and_then(|s| s.parse().ok()).unwrap_or(1000);

    let now = read();
    let before = std::fs::read_to_string(&state)
        .ok()
        .and_then(|s| parse(&s))
        .filter(|b| now.at_ns > b.at_ns && now.at_ns - b.at_ns <= max_age * 1_000_000_000 && now.at_ns - b.at_ns >= 100_000_000);
    let (before, now) = match before {
        Some(b) => (b, now),
        None => {
            std::thread::sleep(Duration::from_millis(interval));
            (now, read())
        }
    };
    let _ = std::fs::write(&state, format!("{} {} {} {} {} {}\n", now.at_ns, now.busy, now.idle, now.swapins, now.ops, now.bytes));

    let secs = (now.at_ns - before.at_ns) as f64 / 1e9;
    let busy = now.busy.saturating_sub(before.busy) as f64;
    let idle = now.idle.saturating_sub(before.idle) as f64;
    let idle_share = if busy + idle > 0.0 { idle * 100.0 / (busy + idle) } else { 0.0 };
    let swap = now.swapins.saturating_sub(before.swapins) as f64 / secs;
    let tps = now.ops.saturating_sub(before.ops) as f64 / secs;
    let mbs = now.bytes.saturating_sub(before.bytes) as f64 / 1_048_576.0 / secs;
    println!("{:.2} {} {} {:.2}", idle_share, swap.round() as u64, tps.round() as u64, mbs);
}
