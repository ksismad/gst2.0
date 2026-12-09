/**
 * Place-of-supply determination (IGST Act s.7-12, CGST Act s.10).
 *
 * This module encodes the common cases and returns the *basis* it used so the
 * caller can show the taxpayer why a supply was treated as intra- or
 * inter-state. It does not pretend to cover every notification; when facts
 * are missing it returns `confident: false` instead of guessing.
 */

import { stateCodeOf, stateNameOf } from './states.js';

/**
 * @typedef {{
 *   supplierState: string | number,
 *   recipientState?: string | number | null,
 *   placeOfSupply?: string | number | null,
 *   recipientRegistered?: boolean,
 *   goods?: boolean,
 *   movement?: boolean,
 *   serviceType?: 'general' | 'immovable-property' | 'transport-of-goods' | 'restaurant' | 'event' | 'training',
 *   propertyState?: string | number | null,
 *   destinationState?: string | number | null,
 * }} PlaceOfSupplyInput
 *
 * @typedef {{
 *   code: string | null,
 *   name: string | null,
 *   basis: string,
 *   confident: boolean,
 *   warnings: string[],
 * }} PlaceOfSupplyResult
 */

/**
 * @param {PlaceOfSupplyInput} input
 * @returns {PlaceOfSupplyResult}
 */
export function determinePlaceOfSupply(input) {
  const warnings = [];
  const supplier = stateCodeOf(input.supplierState);
  const recipient = stateCodeOf(input.recipientState);
  const explicit = stateCodeOf(input.placeOfSupply);
  const property = stateCodeOf(input.propertyState);
  const destination = stateCodeOf(input.destinationState);
  const goods = input.goods ?? true;
  const registered = input.recipientRegistered ?? false;

  /** @param {string | null} code @param {string} basis */
  const result = (code, basis) => ({
    code,
    name: code === null ? null : stateNameOf(code),
    basis,
    confident: code !== null,
    warnings,
  });

  if (!supplier) {
    warnings.push('supplier state is missing or unknown');
  }

  if (explicit) return result(explicit, 'explicit place of supply');
  if (input.placeOfSupply !== undefined && input.placeOfSupply !== null) {
    warnings.push(`placeOfSupply ${JSON.stringify(input.placeOfSupply)} is not a known state; ignored`);
  }

  if (!goods) {
    switch (input.serviceType) {
      case 'immovable-property':
        if (property) return result(property, 'IGST s.12(3): location of immovable property');
        warnings.push('immovable-property supply needs propertyState');
        return result(null, 'unresolved');
      case 'restaurant':
        if (supplier) return result(supplier, 'IGST s.12(7): location where services are performed');
        return result(null, 'unresolved');
      case 'transport-of-goods':
        if (destination) return result(destination, 'IGST s.12(8): destination of goods');
        if (registered && recipient) return result(recipient, 'IGST s.12(8): registered recipient location');
        warnings.push('transport-of-goods supply needs destinationState');
        return result(null, 'unresolved');
      default:
        break;
    }

    if (registered) {
      if (!recipient) {
        warnings.push('registered recipient requires recipientState');
        return result(null, 'unresolved');
      }
      return result(recipient, 'IGST s.12(2)(a): registered recipient location');
    }
    if (recipient) return result(recipient, 'IGST s.12(2)(b): address on record');
    if (supplier) {
      warnings.push('no recipient address on record; falling back to supplier location');
      return result(supplier, 'IGST s.12(2)(b) proviso: supplier location');
    }
    return result(null, 'unresolved');
  }

  // Goods
  if ((input.movement ?? true) === false) {
    if (supplier) return result(supplier, 'IGST s.10(1)(c): goods not moved, location at handover');
    return result(null, 'unresolved');
  }
  if (destination) return result(destination, 'IGST s.10(1)(a): destination of goods');
  if (recipient) return result(recipient, 'IGST s.10(1)(a): recipient location as delivery destination');
  warnings.push('goods supply needs the delivery destination');
  return result(null, 'unresolved');
}

/**
 * @param {string | number | null | undefined} supplierState
 * @param {string | number | null | undefined} placeOfSupply
 * @returns {'intra' | 'inter' | null}
 */
export function classifySupply(supplierState, placeOfSupply) {
  const supplier = stateCodeOf(supplierState);
  const pos = stateCodeOf(placeOfSupply);
  if (!supplier || !pos) return null;
  return supplier === pos ? 'intra' : 'inter';
}

/**
 * Convenience wrapper that also validates that the two sides agree.
 * @param {{ supplierState: string | number, placeOfSupply: string | number }} input
 */
export function splitFor(supplierState, placeOfSupply) {
  const classification = classifySupply(supplierState, placeOfSupply);
  return {
    classification,
    cgst: classification === 'intra',
    sgst: classification === 'intra',
    igst: classification === 'inter',
  };
}
