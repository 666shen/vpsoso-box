package repo

import (
	"errors"
	"strings"

	"gorm.io/gorm"

	"go-backend/internal/store/model"
)

func (r *Repository) GetNodeGateway(nodeID int64) (*model.NodeGateway, error) {
	var g model.NodeGateway
	err := r.db.Where("node_id = ?", nodeID).First(&g).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	return &g, err
}

func (r *Repository) ListNodeGateways() ([]model.NodeGateway, error) {
	var rows []model.NodeGateway
	err := r.db.Find(&rows).Error
	return rows, err
}

func (r *Repository) SaveNodeGateway(g *model.NodeGateway) error {
	if g.ID == 0 {
		existing, err := r.GetNodeGateway(g.NodeID)
		if err != nil {
			return err
		}
		if existing != nil {
			g.ID = existing.ID
		}
	}
	if g.ID == 0 {
		return r.db.Create(g).Error
	}
	return r.db.Save(g).Error
}

func (r *Repository) UpdateNodeGatewayFields(nodeID int64, fields map[string]interface{}) error {
	if len(fields) == 0 {
		return nil
	}
	res := r.db.Model(&model.NodeGateway{}).Where("node_id = ?", nodeID).Updates(fields)
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		g := model.NodeGateway{
			NodeID:        nodeID,
			HTTPPort:      81,
			HTTPSPort:     444,
			BlackholePort: 59999,
			Status:        "uninstalled",
		}
		if err := r.db.Create(&g).Error; err != nil {
			return err
		}
		return r.db.Model(&model.NodeGateway{}).Where("node_id = ?", nodeID).Updates(fields).Error
	}
	return nil
}

func (r *Repository) ListGatewayRoutes(nodeID int64) ([]model.GatewayRoute, error) {
	var rows []model.GatewayRoute
	q := r.db.Order("node_id ASC, domain ASC, id ASC")
	if nodeID > 0 {
		q = q.Where("node_id = ?", nodeID)
	}
	err := q.Find(&rows).Error
	return rows, err
}

func (r *Repository) GetGatewayRoute(id int64) (*model.GatewayRoute, error) {
	var row model.GatewayRoute
	err := r.db.First(&row, id).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	return &row, err
}

func (r *Repository) GetGatewayRouteByInbound(inboundID int64) (*model.GatewayRoute, error) {
	var row model.GatewayRoute
	err := r.db.Where("inbound_id = ?", inboundID).First(&row).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	return &row, err
}

func (r *Repository) GetGatewayRouteByNodeDomain(nodeID int64, domain string) (*model.GatewayRoute, error) {
	var row model.GatewayRoute
	err := r.db.Where("node_id = ? AND domain = ?", nodeID, strings.ToLower(strings.TrimSpace(domain))).First(&row).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	return &row, err
}

func (r *Repository) SaveGatewayRoute(row *model.GatewayRoute) error {
	row.Domain = strings.ToLower(strings.TrimSpace(row.Domain))
	if row.ID == 0 {
		return r.db.Create(row).Error
	}
	return r.db.Save(row).Error
}

func (r *Repository) DeleteGatewayRoute(id int64) error {
	return r.db.Delete(&model.GatewayRoute{}, id).Error
}

func (r *Repository) DeleteGatewayRoutesByInbound(inboundID int64) error {
	return r.db.Where("inbound_id = ?", inboundID).Delete(&model.GatewayRoute{}).Error
}

func (r *Repository) DeleteGatewayByNode(nodeID int64) error {
	if err := r.db.Where("node_id = ?", nodeID).Delete(&model.GatewayRoute{}).Error; err != nil {
		return err
	}
	return r.db.Where("node_id = ?", nodeID).Delete(&model.NodeGateway{}).Error
}
