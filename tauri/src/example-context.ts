// Conservative veto for explicit example framing. This never selects a skill,
// infers an industry or authorizes any action. A real task can itself be a test.
export function illustrative(text: string) {
  return /예를\s*들(?:어|면|자면)|예시(?:로|야|일|입|인|였|라|만|를|에|\s|$)|가정(?:해\s*보|한다면|하자|하고|일\s*뿐)|가상의?\s*(?:상황|사례|예시)|테스트(?:\s*중|용으로)|시연용|연습용|\b(?:for example|hypothetically|as an example)\b/iu.test(
    text.normalize("NFKC"),
  );
}
