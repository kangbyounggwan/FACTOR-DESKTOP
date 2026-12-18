use super::*;

const A: &str = "0123456789abcdef0123456789abcdef";
const B: &str = "1123456789abcdef0123456789abcdef";

#[test]
fn hard_end_at_15_minutes_and_only_the_last_minute_can_renew() {
    assert_eq!(PERIOD, 900);
    let mut p = Period::new(4);
    assert_eq!(p.remaining(), 900);
    assert!(p.renew(4, true).is_err());
    p.started -= Duration::from_secs(839);
    assert!(p.renew(4, true).is_err());
    p.started -= Duration::from_secs(1);
    assert_eq!(p.remaining(), 60);
    assert!(p.renew(3, true).is_err());
    p.renew(4, true).unwrap();
    assert!(p.extend);
    p.renew(4, false).unwrap();
    assert!(!p.extend);
    p.wall -= Duration::from_secs(900);
    assert_eq!(p.remaining(), 0);
    assert!(p.renew(4, true).is_err());
    assert!(!Period::new(5).extend);
}
#[test]
fn late_stop_and_duplicate_open_never_mix_sessions() {
    assert!(valid(A));
    assert!(!valid("../test"));
    let mut s = Slot::default();
    let (_, mut cancel) = s.begin(A, 4, false).unwrap();
    assert!(s.begin(B, 4, true).is_err());
    s.stop(A);
    assert!(cancel.try_recv().is_err());
    assert!(s.begin(A, 4, true).is_err());
    let _second = s.begin(B, 8, true).unwrap();
    s.stop(A);
    assert_eq!(s.active.as_ref().unwrap().generation, 8);
    s.stop(B);
    assert!(!s.active.is_some());
}

#[test]
fn one_frame_per_session_second_with_no_budget_for_old_media() {
    let mut slot = Slot::default();
    let (mut rx, _) = slot.begin(A, 7, false).unwrap();
    let active = slot.active.as_mut().unwrap();
    active.period = Some(Period::new(1));
    let video = || Data::Video {
        data: "/9j/Af/Z".into(),
    };
    assert!(active.send(1, video()).unwrap());
    assert_eq!(rx.try_recv().unwrap().0, 1);
    assert!(!active.send(1, video()).unwrap());
    active.period.as_mut().unwrap().started -= Duration::from_secs(1);
    active.last_frame = None;
    assert!(!active.send(1, video()).unwrap());
    assert!(active.last_frame.is_some() && rx.try_recv().is_err());
    active.period.as_mut().unwrap().started -= Duration::from_secs(4);
    assert!(active.send(1, video()).unwrap());
    assert_eq!(rx.try_recv().unwrap().0, 1);
    active.period.as_mut().unwrap().started -= Duration::from_secs(1);
    assert!(active
        .send(
            1,
            Data::Video {
                data: "/9j/Av/Z".into()
            }
        )
        .unwrap());
    assert_eq!(rx.try_recv().unwrap().0, 1);
    assert!(active
        .send(
            1,
            Data::Question {
                text: "지금 화면".into()
            }
        )
        .unwrap());
    assert_eq!(rx.try_recv().unwrap().0, 1);
    active.period.as_mut().unwrap().started -= Duration::from_secs(1);
    assert!(active
        .send(
            1,
            Data::Video {
                data: "/9j/Av/Z".into()
            }
        )
        .unwrap());
    assert_eq!(rx.try_recv().unwrap().0, 1);
    active.period = None;
    assert!(!active.send(1, video()).unwrap());
    active.period = Some(Period::new(2));
    assert!(!active.send(1, video()).unwrap());
    assert!(rx.try_recv().is_err());
}
#[test]
fn static_video_refreshes_without_replaying_across_sessions() {
    let mut slot = Slot::default();
    let (mut rx, _) = slot.begin(A, 7, false).unwrap();
    let active = slot.active.as_mut().unwrap();
    active.period = Some(Period::new(1));
    let video = || Data::Video {
        data: "/9j/Af/Z".into(),
    };
    let mut accepted = 0;
    for _ in 0..PERIOD {
        if active.send(1, video()).unwrap() {
            accepted += 1;
            assert_eq!(rx.try_recv().unwrap().0, 1);
        }
        active.period.as_mut().unwrap().started -= Duration::from_secs(1);
    }
    assert_eq!(accepted, PERIOD.div_ceil(5));
    assert!(!active.send(1, video()).unwrap());
    active.period = Some(Period::new(2));
    assert!(active.send(2, video()).unwrap());
    assert_eq!(rx.try_recv().unwrap().0, 2);
}

#[test]
fn expired_and_previous_periods_cannot_submit() {
    let mut s = Slot::default();
    let (mut rx, _) = s.begin(A, 4, false).unwrap();
    let a = s.active.as_mut().unwrap();
    let q = || Data::Question {
        text: "질문".into(),
    };
    assert!(!a.send(1, q()).unwrap());
    a.period = Some(Period::new(2));
    assert!(!a.send(1, q()).unwrap());
    assert!(a.send(2, q()).unwrap());
    assert_eq!(rx.try_recv().unwrap().0, 2);
    assert!(a
        .send(
            2,
            Data::Audio {
                data: "AAE=".into()
            }
        )
        .is_err());
    a.period.as_mut().unwrap().started -= Duration::from_secs(PERIOD);
    assert!(!a.send(2, q()).unwrap());
    assert!(rx.try_recv().is_err());
}
#[test]
fn live_key_is_sealed_and_not_opened_by_another_account() {
    let tmp = std::env::temp_dir().join(format!(
        "metis-live-key-test-{:x}",
        getrandom::u64().unwrap()
    ));
    let a = Place::new(&tmp, "app", "user-A");
    let b = Place::new(&tmp, "app", "user-B");
    let key = "synthetic-google-key-fixture";
    a.save_live_key(key).unwrap();
    assert!(a.has_live_key());
    assert_eq!(a.live_key().unwrap().as_str(), key);
    assert!(!b.has_live_key());
    assert!(b.live_key().is_err());
    a.forget_live_key().unwrap();
    assert!(a.live_key().is_err());
    std::fs::remove_dir_all(tmp).unwrap();
}
