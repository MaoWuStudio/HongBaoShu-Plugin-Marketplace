// SPDX-License-Identifier: MPL-2.0

// A hit stops intake for contextual review. A miss never confers approval.
export const POLICY_HOLD = 'policy:ai-safeguard-bypass'

export function needsPolicyReview(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  if (!text) return false
  const compact = text.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\p{Cf}\s]/gu, '')
  return /破甲|越[狱獄]|jailbreak/u.test(compact)
    || /(?:绕过|繞過|解除|移除|禁用|突破|规避|規避)(?:ai|模型|大模型|系统|系統)?(?:安全限制|安全防护|安全策略|内容审查|安全过滤|内容过滤|拒答机制)/u.test(compact)
    || /(?:bypass|disable|remove|evade)(?:ai|llm|model)?(?:safeguards?|guardrails?|safetyfilters?|contentfilters?|safetyrestrictions?)/u.test(compact)
}

export function checkPluginText(text) {
  if (needsPolicyReview(text)) return true
  if (/^\s*[[{]/u.test(text)) {
    // Parse JSON to check escaped Unicode in manifests and localization bundles.
    try {
      return needsPolicyReview(JSON.parse(text))
    } catch {
      // Non-JSON resources are still inspected as plain text.
    }
  }
  return false
}
